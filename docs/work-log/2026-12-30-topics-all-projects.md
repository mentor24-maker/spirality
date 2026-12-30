## 2026-12-30 — Add 'All Projects' option to dropdown on Topics

The Topics page's Project dropdown now offers **All Projects** first, as Tasks and Reporting do. Pick it and the page lists the topics and tags of every project you can see, each row naming its project, with a Project heading you can sort by. Search also finds a project by its name.

A tag used in two projects stays two rows, one per project, each with its own task count, because tags belong to a project. Edit and Delete on any row change only that row's project, and the delete question names the project. The Add Topic and Add Tag forms gain a Project dropdown that starts on "Pick a Project"; a create with none picked is refused on the page before anything is sent. Every success message still waits for the list to read back. The choice is remembered like the other pages remember it, so arriving from Tasks on All Projects opens Topics on All Projects. Docs and API Usage still show one project at a time.

Behind it is one new read, `GET /all-projects/topics`, limited to the projects the person is on, the same way the All Projects board is.
