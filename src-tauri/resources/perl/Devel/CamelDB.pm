# Devel::CamelDB - the CamelCode debugger backend.
#
# Loaded with:  CAMELDB_PORT=NNNN perl -d:CamelDB script.pl
# Talks newline-delimited JSON over a TCP socket to the IDE. Uses only core modules.
package Devel::CamelDB;
our $VERSION = '0.1';

package DB;
use strict;
no strict 'refs';
no warnings;

BEGIN {
    require IO::Socket::INET;
    require IO::Select;
    require JSON::PP;
    require File::Spec;
    require Cwd;
}

our ($single, $trace, $signal, $sub, %sub, @args);
our $depth = 0;
our $mode = 'continue';     # continue | step | next | out
our $step_depth = 0;
our %breakpoints;           # abs file => { line => condition-or-1 }
our $sock;
our $select;
our $json = JSON::PP->new->canonical->allow_nonref->allow_unknown->allow_blessed->convert_blessed(0);
our %abs_cache;
our $counter = 0;
our $started = 0;
our $own_file = __FILE__;
our $initial_cwd = Cwd::getcwd();
our $stop_on_entry = $ENV{CAMELDB_STOP_ON_ENTRY} ? 1 : 0;
our $stack_cache;
our $has_padwalker = !$ENV{CAMELDB_NO_PADWALKER} && eval { require PadWalker; 1 } ? 1 : 0;
our $has_lsub = 0;

sub _send {
    my ($msg) = @_;
    return unless $sock;
    print {$sock} $json->encode($msg) . "\n";
}

sub _recv {
    return undef unless $sock;
    my $line = <$sock>;
    if (!defined $line) { $sock = undef; return undef }
    my $msg = eval { $json->decode($line) };
    return $msg;
}

sub _abs {
    my ($f) = @_;
    return $abs_cache{$f} //= do {
        my $p = ($f =~ /^\(eval/ || $f eq '-e') ? $f
              : File::Spec->rel2abs($f, $initial_cwd);
        $p =~ s{\\}{/}g;
        $p;
    };
}

sub _connect {
    my $port = $ENV{CAMELDB_PORT} or return;
    $sock = IO::Socket::INET->new(PeerAddr => '127.0.0.1', PeerPort => $port, Proto => 'tcp')
        or do { warn "CamelDB: cannot connect to IDE on port $port: $!\n"; return };
    $sock->autoflush(1);
    binmode $sock, ':raw';
    $select = IO::Select->new($sock);
    _send({ event => 'hello', pid => $$, perl => sprintf('%vd', $^V), padwalker => $has_padwalker });
    # Configuration phase: breakpoints etc. until "configurationDone".
    while (my $m = _recv()) {
        last if _handle($m, 1);
    }
}

# -- value serialisation ----------------------------------------------------

sub _summary {
    my ($v) = @_;
    return 'undef' unless defined $v;
    if (my $r = ref $v) {
        my $cls = Scalar::Util::blessed($v);
        my $type = Scalar::Util::reftype($v);
        my $prefix = $cls ? "$cls=" : '';
        return $prefix . "ARRAY(" . scalar(@$v) . ")" if $type eq 'ARRAY';
        return $prefix . "HASH(" . scalar(keys %$v) . ")" if $type eq 'HASH';
        return $prefix . "CODE" if $type eq 'CODE';
        return $prefix . "\\" . _summary($$v) if $type eq 'SCALAR' || $type eq 'REF';
        return "$v";
    }
    return $v if $v =~ /^-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/;
    my $s = $v;
    $s = substr($s, 0, 200) . '…' if length $s > 200;
    $s =~ s/\\/\\\\/g; $s =~ s/"/\\"/g; $s =~ s/\n/\\n/g; $s =~ s/\t/\\t/g;
    return qq{"$s"};
}

sub _node {
    my ($name, $v, $level, $seen) = @_;
    my $n = { name => $name, value => _summary($v) };
    my $type = ref($v) ? Scalar::Util::reftype($v) : '';
    $n->{type} = ref($v) || (defined $v ? 'scalar' : 'undef');
    return $n unless $type eq 'ARRAY' || $type eq 'HASH' || $type eq 'REF' || $type eq 'SCALAR';
    if ($seen->{Scalar::Util::refaddr($v)}++) { $n->{value} .= ' (cycle)'; return $n }
    if ($level >= 4) { $n->{children} = []; $n->{truncated} = 1; return $n }
    my @kids;
    if ($type eq 'ARRAY') {
        my $max = $#$v < 199 ? $#$v : 199;
        push @kids, _node("[$_]", $v->[$_], $level + 1, $seen) for 0 .. $max;
        push @kids, { name => '…', value => (@$v - 200) . ' more' } if @$v > 200;
    } elsif ($type eq 'HASH') {
        my @k = sort keys %$v;
        my $i = 0;
        for my $k (@k) {
            if (++$i > 200) { push @kids, { name => '…', value => (@k - 200) . ' more' }; last }
            push @kids, _node("{$k}", $v->{$k}, $level + 1, $seen);
        }
    } else {
        push @kids, _node('$', $$v, $level + 1, $seen);
    }
    $n->{children} = \@kids;
    return $n;
}

sub _var_node {
    my ($name, $ref) = @_;
    my $sigil = substr($name, 0, 1);
    return _node($name, $$ref, 0, {}) if $sigil eq '$';
    if ($sigil eq '@') { my $n = _node($name, [@$ref], 0, {}); $n->{type} = 'array'; $n->{value} = "(" . scalar(@$ref) . " items)"; return $n }
    if ($sigil eq '%') { my $n = _node($name, {%$ref}, 0, {}); $n->{type} = 'hash'; $n->{value} = "(" . scalar(keys %$ref) . " keys)"; return $n }
    return { name => $name, value => '?' };
}

# Names of lexicals visible at the stop point, without PadWalker: scan the source,
# tracking brace depth so declarations from closed blocks drop out of scope.
sub _scan_lexicals {
    my ($file, $line) = @_;
    my $src = \@{"main::_<$file"};
    return () unless @$src;
    my @decls;
    my $level = 0;
    my $pod = 0;
    for my $l (1 .. $line - 1) {
        my $t = $src->[$l] // '';
        if ($t =~ /^=(\w+)/) { $pod = $1 ne 'cut'; next }
        next if $pod;
        last if $t =~ /^__(?:END|DATA)__/;
        $t =~ s/(["'])(?:\\.|(?!\1).)*\1/""/g;   # drop string literals
        $t =~ s/#.*$//;
        while ($t =~ /(\{)|(\})|\b(?:my|our|state)\s*(\([^)]*\)|[\$\@%]\w+)/g) {
            if (defined $1) { $level++ }
            elsif (defined $2) { $level--; @decls = grep { $_->[1] <= $level } @decls }
            else { push @decls, [$_, $level] for ($3 =~ /([\$\@%]\w+)/g) }
        }
    }
    my %seen;
    return reverse grep { !$seen{$_}++ } reverse map { $_->[0] } @decls;
}

# eval in package DB is evaluated in the lexical scope of the first non-DB frame.
sub _eval_in_user {
    my ($expr, $context_pkg) = @_;
    local $@;
    my @r = eval "package $context_pkg; no strict; no warnings; $expr";
    return (undef, $@) if $@;
    return (@r == 1 ? $r[0] : \@r, undef);
}

# Lexical pads of the user's call frames, innermost first (PadWalker only).
# PadWalker levels count from the calling sub, so find DB::DB on the stack and
# walk outwards from there, skipping our own DB::sub trampoline.
sub _user_pads {
    my $db_level;
    for (my $k = 0; my @c = caller($k); $k++) {
        if ($c[3] eq 'DB::DB') { $db_level = $k; last }
    }
    return () unless defined $db_level;
    my @pads;
    for (my $k = $db_level + 1; $k < 500; $k++) {
        my $pad = eval { PadWalker::peek_my($k) } or last;
        next if exists $pad->{'$__camel_trampoline'};
        push @pads, $pad;
    }
    return @pads;
}

sub _variables {
    my ($index) = @_;
    my $frames = $stack_cache || [];
    $index = 0 unless $index && $index =~ /^\d+$/ && $index < @$frames;
    my $frame = $frames->[$index] or return {};
    my ($pkg, $file, $line) = @{$frame}{qw(package file line)};
    my @nodes;
    if ($has_padwalker) {
        # An eval { } block is merged into its enclosing sub's pad, so the frame just
        # outside an eval shares the eval frame's pad.
        my $pad_index = $index;
        $pad_index-- for grep { $frames->[$_]{sub} eq '(eval)' } 0 .. $index - 1;
        my @pads = _user_pads();
        if (my $my = $pads[$pad_index]) {
            push @nodes, _var_node($_, $my->{$_}) for sort keys %$my;
        }
    } elsif ($index == 0) {
        for my $name (_scan_lexicals($frame->{raw_file}, $line)) {
            my ($val, $err) = _eval_in_user("\\$name", $pkg);
            next if $err || !defined $val;
            push @nodes, _var_node($name, $val);
        }
    } else {
        push @nodes, { name => '(install PadWalker to see the variables of outer frames)', type => 'note', value => '' };
    }
    my @globals;
    for my $g ('$_', '@ARGV', '%ENV', '$0', '$@', '$!') {
        my ($val) = _eval_in_user("\\$g", 'main');
        push @globals, _var_node($g, $val) if $val;
    }
    # package variables of the current package
    my @pkgvars;
    my $stash = \%{"${pkg}::"};
    for my $k (sort keys %$stash) {
        next if $k =~ /::$/ || $k =~ /^(?:BEGIN|END|INIT|CHECK|UNITCHECK|ISA|EXPORT|EXPORT_OK|EXPORT_TAGS|VERSION|AUTOLOAD|DESTROY|import|__ANON__)$/ || $k =~ /^_</ || $k =~ /[^\w]/;
        my $glob = $stash->{$k};
        next unless ref(\$glob) eq 'GLOB';
        push @pkgvars, _var_node("\$${pkg}::$k", \${*$glob}) if defined ${*$glob};
        push @pkgvars, _var_node("\@${pkg}::$k", \@{*$glob}) if @{*$glob};
        push @pkgvars, _var_node("%${pkg}::$k", \%{*$glob}) if %{*$glob} && $pkg ne 'main';
        last if @pkgvars > 100;
    }
    return { locals => \@nodes, package => \@pkgvars, globals => \@globals };
}

sub _stack {
    my @frames;
    my $i = 0;
    my @raw;
    while (my @c = caller($i++)) { push @raw, [@c] }
    # $raw[k] = (pkg, file, line, sub-called-at-that-line, ...); location of frame k is raw[k] file/line,
    # running inside sub raw[k+1][3].
    for my $k (0 .. $#raw) {
        my ($pkg, $file, $line) = @{$raw[$k]};
        next if $file eq $own_file;
        my $sub = $k + 1 <= $#raw ? $raw[$k + 1][3] : 'main';
        next if $raw[$k][3] eq 'DB::sub' && $file eq $own_file;
        $sub = 'main' if !defined $sub;
        next if $sub eq 'DB::DB' || $sub eq 'DB::_stop';
        # Calls go through DB::sub; report the real sub name.
        if ($sub eq 'DB::sub') {
            my $j = $k + 2;
            $sub = $j <= $#raw ? $raw[$j][3] : 'main';
        }
        push @frames, { package => $pkg, file => _abs($file), raw_file => $file, line => $line, sub => $sub };
    }
    # Collapse duplicate entries caused by the DB::sub trampoline.
    my @out;
    for my $f (@frames) {
        next if @out && $out[-1]{file} eq $f->{file} && $out[-1]{line} == $f->{line};
        push @out, $f;
    }
    return \@out;
}

sub _set_breakpoints {
    my ($m) = @_;
    my $file = $m->{file};
    $file =~ s{\\}{/}g;
    my %lines;
    for my $bp (@{ $m->{breakpoints} || [] }) {
        $lines{ $bp->{line} } = (defined $bp->{condition} && length $bp->{condition}) ? $bp->{condition} : 1;
    }
    if (%lines) { $breakpoints{$file} = \%lines } else { delete $breakpoints{$file} }
    $single = 1;
}


# Handle one command. Returns true when execution should resume.
sub _handle {
    my ($m, $config) = @_;
    my $cmd = $m->{cmd} // '';
    my $id = $m->{id};
    if ($cmd eq 'setBreakpoints') { _set_breakpoints($m); _send({ id => $id, ok => 1 }); return 0 }
    if ($cmd eq 'configurationDone') { _send({ id => $id, ok => 1 }); return 1 }
    if ($cmd eq 'continue') { $mode = 'continue'; _send({ id => $id, ok => 1 }); return 1 }
    if ($cmd eq 'stepIn')   { $mode = 'step'; _send({ id => $id, ok => 1 }); return 1 }
    if ($cmd eq 'next')     { $mode = 'next'; $step_depth = $depth; _send({ id => $id, ok => 1 }); return 1 }
    if ($cmd eq 'stepOut')  { $mode = 'out'; $step_depth = $depth; _send({ id => $id, ok => 1 }); return 1 }
    if ($cmd eq 'terminate') { _send({ id => $id, ok => 1 }); $sock = undef; CORE::exit(0) }
    if ($cmd eq 'pause') { $mode = 'step'; _send({ id => $id, ok => 1 }); return 0 }
    if ($cmd eq 'stack') { _send({ id => $id, frames => $stack_cache || [] }); return 0 }
    if ($cmd eq 'variables') {
        _send({ id => $id, scopes => _variables($m->{frame}) });
        return 0;
    }
    if ($cmd eq 'evaluate') {
        my $frame = ($stack_cache || [])->[0] || { package => 'main' };
        my ($val, $err) = _eval_in_user($m->{expression}, $frame->{package});
        if ($err) { $err =~ s/ at \(eval \d+\).*//s; _send({ id => $id, error => $err }) }
        else { _send({ id => $id, result => _node($m->{expression}, $val, 0, {}) }) }
        return 0;
    }
    _send({ id => $id, error => "unknown command '$cmd'" });
    return 0;
}

sub _stop {
    my ($reason, $file, $line) = @_;
    $stack_cache = _stack();
    _send({ event => 'stopped', reason => $reason, file => _abs($file), line => $line, frames => $stack_cache });
    while (1) {
        my $m = _recv();
        if (!defined $m) {    # IDE went away: run to completion
            $mode = 'continue'; %breakpoints = (); $single = 0; last;
        }
        last if _handle($m, 0);
    }
    $stack_cache = undef;
}

sub DB {
    return unless $sock;
    my ($pkg, $file, $line) = caller;
    return if $file eq $own_file;
    # Poll for a pause request now and then without slowing every statement.
    if ((++$counter & 1023) == 0 && $select->can_read(0)) {
        my $m = _recv();
        _handle($m, 0) if $m;
    }
    if (!$started) {
        $started = 1;
        if ($stop_on_entry) { return _stop('entry', $file, $line) }
    }
    if (%breakpoints) {
        my $abs = _abs($file);
        if (my $bps = $breakpoints{$abs}) {
            if (defined(my $cond = $bps->{$line})) {
                my $hit = 1;
                if ($cond ne '1') { my ($v) = _eval_in_user($cond, $pkg); $hit = $v ? 1 : 0 }
                return _stop('breakpoint', $file, $line) if $hit;
            }
        }
    }
    return _stop('step', $file, $line) if $mode eq 'step';
    return _stop('step', $file, $line) if $mode eq 'next' && $depth <= $step_depth;
    return _stop('step', $file, $line) if $mode eq 'out' && $depth < $step_depth;
}

sub sub {
    my $__camel_trampoline;    # marks this pad so the variables view can skip it
    local $depth = $depth + 1;
    if (wantarray) {
        my @r = &$sub;
        return @r;
    } elsif (defined wantarray) {
        my $r = &$sub;
        return $r;
    } else {
        &$sub;
        return;
    }
}

END {
    _send({ event => 'exited', code => $? }) if $sock;
}

# Runs while perl loads this module (before the main script is compiled).
require Scalar::Util;
_connect();
$single = 1;    # call DB::DB for every statement; breakpoints are checked there
$trace = 0;

1;
