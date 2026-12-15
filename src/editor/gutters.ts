// Breakpoint gutter, debugger execution line and VCS change markers.
import { EditorView, gutter, GutterMarker, Decoration, type DecorationSet } from "@codemirror/view";
import { StateEffect, StateField, RangeSet, RangeSetBuilder, type Extension } from "@codemirror/state";

// ---- breakpoints -----------------------------------------------------------
class BreakpointMarker extends GutterMarker {
  constructor(readonly conditional: boolean) {
    super();
  }
  eq(o: BreakpointMarker) {
    return o.conditional === this.conditional;
  }
  toDOM() {
    const el = document.createElement("div");
    el.className = "cm-breakpoint" + (this.conditional ? " conditional" : "");
    el.title = this.conditional ? "Conditional breakpoint" : "Breakpoint";
    return el;
  }
}
const bpMarker = new BreakpointMarker(false);
const bpCondMarker = new BreakpointMarker(true);

export interface BreakpointSpec { line: number; condition?: string }
export const setBreakpointsEffect = StateEffect.define<BreakpointSpec[]>();

export const breakpointField = StateField.define<RangeSet<GutterMarker>>({
  create: () => RangeSet.empty,
  update(set, tr) {
    set = set.map(tr.changes);
    for (const e of tr.effects) {
      if (e.is(setBreakpointsEffect)) {
        const b = new RangeSetBuilder<GutterMarker>();
        const lines = [...e.value].filter((x) => x.line >= 1 && x.line <= tr.state.doc.lines).sort((a, b) => a.line - b.line);
        for (const bp of lines) {
          const pos = tr.state.doc.line(bp.line).from;
          b.add(pos, pos, bp.condition ? bpCondMarker : bpMarker);
        }
        set = b.finish();
      }
    }
    return set;
  },
});

export function getBreakpoints(view: EditorView): BreakpointSpec[] {
  const out: BreakpointSpec[] = [];
  const it = view.state.field(breakpointField).iter();
  while (it.value) {
    out.push({ line: view.state.doc.lineAt(it.from).number, condition: (it.value as BreakpointMarker).conditional ? "?" : undefined });
    it.next();
  }
  return out;
}

export function breakpointGutter(onToggle: (view: EditorView, line: number, withCondition: boolean) => void): Extension {
  return [
    breakpointField,
    gutter({
      class: "cm-breakpoint-gutter",
      markers: (v) => v.state.field(breakpointField),
      initialSpacer: () => bpMarker,
      domEventHandlers: {
        mousedown(view, line, event) {
          const ev = event as MouseEvent;
          if (ev.button !== 0) return false;
          onToggle(view, view.state.doc.lineAt(line.from).number, ev.shiftKey);
          return true;
        },
      },
    }),
  ];
}

// ---- current execution line -------------------------------------------------
export const setDebugLineEffect = StateEffect.define<number | null>();
const debugLineDeco = Decoration.line({ class: "cm-debug-line" });
export const debugLineField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    deco = deco.map(tr.changes);
    for (const e of tr.effects) {
      if (e.is(setDebugLineEffect)) {
        if (e.value == null || e.value > tr.state.doc.lines) deco = Decoration.none;
        else deco = Decoration.set([debugLineDeco.range(tr.state.doc.line(e.value).from)]);
      }
    }
    return deco;
  },
  provide: (f) => EditorView.decorations.from(f),
});

// ---- VCS change markers -----------------------------------------------------
class ChangeMarker extends GutterMarker {
  constructor(readonly kind: string) {
    super();
  }
  eq(o: ChangeMarker) {
    return o.kind === this.kind;
  }
  toDOM() {
    const el = document.createElement("div");
    el.className = "cm-vcs-" + this.kind;
    return el;
  }
}
const markers: Record<string, ChangeMarker> = { added: new ChangeMarker("added"), modified: new ChangeMarker("modified"), deleted: new ChangeMarker("deleted") };
export const setChangesEffect = StateEffect.define<{ line: number; count: number; kind: string }[]>();
const changesField = StateField.define<RangeSet<GutterMarker>>({
  create: () => RangeSet.empty,
  update(set, tr) {
    set = set.map(tr.changes);
    for (const e of tr.effects) {
      if (e.is(setChangesEffect)) {
        const b = new RangeSetBuilder<GutterMarker>();
        const seen = new Set<number>();
        const items = e.value.flatMap((c) => (c.kind === "deleted" ? [{ line: c.line, kind: "deleted" }] : Array.from({ length: c.count }, (_, i) => ({ line: c.line + i, kind: c.kind }))));
        items.sort((a, b) => a.line - b.line);
        for (const it of items) {
          if (it.line < 1 || it.line > tr.state.doc.lines || seen.has(it.line)) continue;
          seen.add(it.line);
          const pos = tr.state.doc.line(it.line).from;
          b.add(pos, pos, markers[it.kind] ?? markers.modified);
        }
        set = b.finish();
      }
    }
    return set;
  },
});
export const vcsGutter: Extension = [changesField, gutter({ class: "cm-vcs-gutter", markers: (v) => v.state.field(changesField) })];
