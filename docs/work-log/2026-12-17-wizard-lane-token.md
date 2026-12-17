## 2026-12-17 — Give a new project's lanes their own Doppler token in the setup wizard (#534)

The setup wizard now gives a new project's lanes their own Doppler key from the start, so it never runs on the Mini's full login. The settings file the wizard writes names the private file for that key, and the block Dane pastes at the sign-ins step ends with the same command that scoped the older projects, run for this one project. A rerun skips it when the file is already there, and makes only the key when the sign-ins are done but the file is missing. No key is printed or typed. Projects set up before this are unchanged.

After review: a project that still ran its old loop could never pass this step, because the command left it out when its old runner did not read the key's file. The wizard now tells the command the project is being set up, so the old runner's check is skipped and the key is made. The test world no longer says the key exists unless the key step made it.
