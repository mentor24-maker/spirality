## 2026-12-22 — Include Add Task bar in Tasks > Console (third pass)

Review found four ways the Console's new Add Task box could misbehave, and
this pass fixes each. A draft left half-typed on Board no longer freezes the
Console's countdowns: the saved words now count as what the box was drawn with,
not as someone typing. Warnings after filing ("project check could not run",
"Not uploaded: ...") now stay on the Console past its once-a-minute redraw, as
they do on Board and List. The old New request address now opens the box on the
Console too. And while the Suggest side has focus, the Console waits instead of
redrawing, so a row you are moving keeps its place. Unused imports left behind
in the Tasks page file were removed.
