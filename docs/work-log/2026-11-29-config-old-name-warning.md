## 2026-11-29 — Make the project config check warn on old productSlug field names (#364)

Two fields in a project's settings file were renamed in November
(`productSlug` became `projectSlug`, `productScripts` became
`projectScripts`). The old spellings still work, but a later ticket will
stop accepting them, and until now nothing showed which projects still used
them.

Now the two setup tools say so. `npm run doctor` and the setup wizard's
first look (`npm run onboard:look`) each print one warning line for every
old name the settings file still uses, naming the new name to use instead.
Nothing else changes: the file loads exactly as before, neither tool's
result changes, and Spirality's own settings file, which already uses the
new names, gets no warning. When no project prints the warning any more, the
old names can safely be removed.
