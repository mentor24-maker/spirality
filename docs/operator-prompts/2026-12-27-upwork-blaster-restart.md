## 2026-12-27: Restarting Upwork Blaster after a merge

1. > I think we need to restart Upwork Blaster to reflect recent changes?

   Led to: a restart of the app on the Mini at 3:20 PM. It had been serving the version built at 2:17 PM, without [upwork-blaster #45](https://github.com/mentor24-maker/upwork-blaster/pull/45), "Add the wordmark to the website header", merged at 3:15 PM.

2. > make it restart automatically after each merge

   Led to: [UB-46](http://mac-mini.local:4180/t/UB-46), "Restart Upwork Blaster automatically after each merge", and [upwork-blaster #46](https://github.com/mentor24-maker/upwork-blaster/pull/46) of the same name. It names the app in the [`server`](../PROJECT_MANIFEST.md#server) field Spirality already had; Spirality's code did not change.

3. > Should we do this on any other apps? PressPlay? Normie

   Led to: the answer no. Neither keeps an app running on the Mini; their docs say they are on Vercel. Reel Spinner's video worker and StarCaster's outreach poster, YouTube media service and browser door do stay running there and could fall behind the same way, but none was behind that day, and the field covers one job that answers on a port. No ticket filed.

4. > UB-46 just merged

   Led to: the finding that the build, review and intake lanes had been running since Dec 24 and had not read the new field, so a merge one of them pulled first would not restart the app.

5. > yes

   Led to: those three lanes restarted at 4:58 PM, each between passes. (The question was whether to restart them.)

6. > /close-check

   Led to: the finding that only this log was missing, and a saved memory on how the restart works, which also says that no automatic restart had been seen yet.

7. > /doc-it

   Led to: [SP-820](http://mac-mini.local:4180/t/SP-820), "Document the server setting's lane restart and log its thread's prompts", which adds this file and the lane restart to [PROJECT_MANIFEST.md](../PROJECT_MANIFEST.md#server).
