# MetaCPAN Lookup

Right-click a module name in a Perl file and choose **Look up on MetaCPAN** (or press Ctrl/Cmd+Alt+M)
to see its abstract, latest version, author, release date and runtime dependencies in a side panel.
Click a dependency to look that up too.

Permissions: **network**, limited to `fastapi.metacpan.org`. Nothing else is sent anywhere; the
request only contains the module name.

Settings (Settings → MetaCPAN Lookup):
- *Follow the cursor*: refresh the panel when you switch files or save.
- *Show dependencies*.
