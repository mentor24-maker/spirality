## 2026-12-27 — Add a ticket rename command to npm run clickup

Sessions and the intake pass can now rename a ticket with one command,
`npm run clickup -- rename --task <id> --name "..."`, instead of writing a
one-off script. It reads the ticket, saves the new name, reads it back and
prints the old and new names. It refuses once a pull request is recorded,
because the pull request's title has to match the ticket's name. A name that
breaks the title rule is saved as given, with a warning. The intake skill and
the engineering guide now name the command.
