## 2026-12-24 — Add a domain step to the onboarding wizard

The setup wizard now has a place for a project's web address. When Dane answers
a domain he already owns (blank still means none), the wizard attaches it to the
project's Vercel project, reads it back, and prints the exact records to set
where the domain is registered. It then looks the domain up and only calls the
step done once the records are set and point at Vercel. Until then the run
stops with the records listed, and a rerun after Dane has set them carries on.

It never buys, renews or transfers a domain and never changes anything at the
registrar: buying is Dane's billing screen, setting the records is his browser
login. A domain that already sits on another Vercel project is refused by that
project's name, and nothing is moved. A text that is not a plain domain name
is refused when the answers are read. The look page gains a Domain row, and the
onboarding checklist gains a section on the step.

Review sent it back once, and it was right. Vercel's list of a project's
domains gives rows with no `id`, and the code kept each row once by `id`, so
every row looked the same and only the last survived: the project's own
`.vercel.app` address, never the domain just attached. On a real project the
step would have said the domain did not read back, and on every rerun told
Dane it was on another project. Rows are now kept by `name`. The step also no
longer reads every "already in use" answer as "on another project": if Vercel
says it is on this very project the step carries on, and any other reason is
passed on in Vercel's own words. The setup page now has a box for the domain
stop that lists the records to set at the registrar, and the stop kind is in
the wizard's list of kinds.
