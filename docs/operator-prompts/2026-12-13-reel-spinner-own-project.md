## 2026-12-13: Reel Spinner becomes a project of its own

A thread run by hand from Spirality's folder, 2026-12-13 to 2026-12-14. RS- is
Reel Spinner's queue and SC- is StarCaster's; pull requests named "Reel
Spinner #" and "StarCaster #" are in those repositories. How the split was
planned and what it taught is in
[../onboarding/REEL_SPINNER.md](../onboarding/REEL_SPINNER.md).

1. > I think Reel Spinner needs to be a project in it's own right with it's own Github repository, Vercel app and Supabase. The reason I've kept it under starcastter is really just because I can't afford more projects on Vercel or Supabase. What do you suggest we do to address this problem?

   Led to: a look at what a separate project would cost, and a suggestion, no change. GitHub and the tracker add nothing, the Vercel plan he already pays for has no fee per project, and a Supabase project is about $10 a month in the paid organization or nothing in a free one. The real cost named was the work of untangling it from StarCaster.

2. > yes, write up the tickets

   Led to: [SC-1006](http://mac-mini.local:4180/t/SC-1006), "List everything Reel Spinner uses in StarCaster" (StarCaster #1189, merged 12/13 at 10:17 PM MT), which wrote StarCaster's `docs/REEL_SPINNER_SPLIT.md`. Then, once Reel Spinner's queue existed (prompts 4 and 5), thirteen tickets in it and one more in StarCaster's, filed 12/14 at about 5:06 PM MT: [RS-2](http://mac-mini.local:4180/t/RS-2), "Create Reel Spinner's Supabase project"; [RS-3](http://mac-mini.local:4180/t/RS-3), "Add the server, screen build and Vercel settings"; [RS-4](http://mac-mini.local:4180/t/RS-4), "Add Reel Spinner's database tables"; [RS-5](http://mac-mini.local:4180/t/RS-5), "Add the sign-in"; [RS-6](http://mac-mini.local:4180/t/RS-6), "Move the stores and API routes from StarCaster"; [RS-7](http://mac-mini.local:4180/t/RS-7), "Move the AI door and its settings from StarCaster"; [RS-8](http://mac-mini.local:4180/t/RS-8), "Move the notes Reel Spinner's steps read"; [RS-9](http://mac-mini.local:4180/t/RS-9), "Move the worker's intake half from StarCaster"; [RS-10](http://mac-mini.local:4180/t/RS-10), "Move the worker's Reel Spinner steps from StarCaster"; [RS-11](http://mac-mini.local:4180/t/RS-11), "Move the screens from StarCaster and add the menu"; [RS-12](http://mac-mini.local:4180/t/RS-12), "Add the command that copies Reel Spinner's data from StarCaster"; [RS-13](http://mac-mini.local:4180/t/RS-13), "Add the nightly database backup on the Mini"; [RS-14](http://mac-mini.local:4180/t/RS-14), "Switch Reel Spinner over to its own app"; and [SC-1029](http://mac-mini.local:4180/t/SC-1029), "Remove Reel Spinner from StarCaster". Each waits on the one before.

3. > We're going to bit the bullet now. I know this is a standalone application. And it's too much to cram into Starcaster. We'll work on a shared login for Starcaster, Spirality, Phoebe, and Reel Spinner along the same lines as Google and it's apps. Make a not of that for us to come back tto.

   (Sent while the session was still gathering facts for prompt 2.)

   Led to: the decision that Reel Spinner is a standalone project, and a saved note that the Alphire apps will share one login. No ticket for the shared login yet. RS-5 says the sign-in it adds is a plain copy of StarCaster's for that reason.

4. > Added as written (Recommended)
   > I already ceated it. Ensure it is private

   (His answers to two questions: whether he had added a queue on the tracker's Add Project page under the slug `reelspinner`, and whether the session should make the repository and how visible it should be.)

   Led to: finding that the repository was `mentor24-maker/reel-spinner` and public, that no queue existed under either name, and that his setup already stood at its sign-ins step under the slug `reel-spinner`. The repository was switched to private and read back. The rule it produced is in [../ONBOARDING_A_PROJECT.md](../ONBOARDING_A_PROJECT.md#before-asking-dane-for-anything-read-what-is-already-set-up).

5. > Done

   (His answer when asked whether the setup's sign-ins step, a command for his own Terminal, had finished.)

   Led to: Reel Spinner set up on Spirality. The setup made the Doppler project `reel-spinner`, the tracker queue `RS` and [RS-1](http://mac-mini.local:4180/t/RS-1), "Add Reel Spinner's Spirality settings file and verify check" (Reel Spinner #1, merged 12/13 at 10:59 PM MT), and its four lanes run on the Mini.

6. > walk me through RS-2 click by click

   Led to: numbered steps for making the Supabase project and putting its address and two keys into Doppler, and a note on RS-3 that the new database uses Supabase's new-style keys.

7. > OK, on Supabase step, we've got a can of worms to untangle. Currently I have two Supabase accounts. The one associated with mentor24 named Alphire Agency has four projects set up. Normie, Pressplay, Starcaster and WaveCentter. Any more projects there will cost me $10/month. The other Supabase account is associated with daneofearth, and it only has Earthbase set up on it. So the easy thing to do would be to just put Reel Spinner on daneofearth.
   >
   > However, logically it would make more sense to have Starcaster, Spirality, Reel Spinner, and eventually Phoebe on the Alphire Agency account, and the other projects (Normie, PressPlay, WaveCenter) on the daneofearth account. Make sense?
   >
   > The question is, how big of a job is that. Or is there a better way?

   Led to: advice, no change. Supabase's Transfer Project moves a project between organizations and keeps its data, address and keys; Supabase bills by organization, so a second paid organization would cost more than today, and the cheaper tidy-up is to keep the paid organization for what needs backups and put the rest in a free one.

8. > OK, I now have four organizations set up on the mentor24-maker account. Here's how I want to allocate the projects:
   >
   > Alphire Agency
   > Starcaster
   > Reel Spinner
   >
   > Dane of Earth
   > Nothing for now (will be ScreenPlaymate later)
   >
   > WaveCentter
   > WaveCenter
   >
   > Mass Density
   > Normie
   > PressPlay
   >
   > So really it's just moving Normie and PressPlay to Mass Density and WaveCenter to WaveCenter, and then I can add Reel Spinner to Alphire.

   Led to: his decision on where each database goes. The session found that nothing had moved yet (two new projects with the same names were empty look-alikes) and that one login gets two free projects across all its organizations, so three could not go free. RS-2 was rewritten for the paid organization with a fresh card, RS-12 got a note that the free plan's size limit no longer applies, and closing RS-13 was proposed.

9. > Oops, I just transferred Normie to Mass Density but I didn'tt check the results. I see Normie is now in Mass Density though.

   Led to: a check, no change. The real Normie had moved, its site's own health check still reached the database, and the empty look-alikes were gone.

10. > [pasted: screenshot of Supabase refusing to transfer Wavecenter because the login is at its limit of two free projects]
    > Looks like WaveCenter can't be moved. So I guess I'm just going to put Reel Spinner on Dane of Earth.

    Led to: the explanation that the limit is per login, so the Dane of Earth organization would refuse it the same way, and the recommendation to put Reel Spinner in the paid organization. WaveCenter's database stays where it was.

11. > PressPlay is now one MassDensity

    Led to: a check, no change. PressPlay's site loaded and its database address answered; a live read from the database was not proven.

12. > [pasted: screenshot of Supabase's new-project form for Reel Spinner in Alphire AI Agency, showing $10 more a month]
    > If I try to add Reel Spinner on Alphire Agency, it is going to charge me $10 more. But you're saying I'll pay less overall because of how it's configured? Explain that again?

    Led to: the arithmetic (the two moves took about $20 a month off before this added $10), and four things to check on the form before creating the project.

13. > I created the reel spinner db. Refresh me on the Doppler settings.

    Led to: the three Doppler commands with the new project's address filled in. The session found the database had landed in the Oregon region and left a note on RS-3 to run the app's functions beside it.

14. > I'm confused on step 2. I copied the sb_secret. Then I clicked the copy icon. Didn't that just erase the secret I just copied? Anyway, I ran the command and it returned saved. Did the key get slipped in there under the hood somehow?

    Led to: finding, without printing any value, that Doppler held the command's own text in place of the key: the session's steps had him copy the key and then copy the command over it. The steps were reordered (command into Terminal first, Return last). The incident is in [../onboarding/REEL_SPINNER.md](../onboarding/REEL_SPINNER.md#where-it-held-up-and-what-each-taught), and the order is saved as a note on how to hand him a secret.

15. > both say saved

    Led to: RS-2 closed as Live after checks that the address and both keys are the right kind and that each opens the new database. The region note went onto RS-14, since RS-3 was already built.

16. > close RS-13

    Led to: RS-13 closed as won't do, with his words and the reason on it (the paid organization keeps daily backups). RS-14 now waits on RS-12 directly and checks Supabase's Backups page at the switch.

17. > merge RS-3

    Led to: nothing to do. Reel Spinner #2 had already been merged by the relay at 7:02 PM MT on 12/14, on his `merge` on the ticket, and RS-3 was Live.

18. > /doc-it

    Led to: [SP-595](http://mac-mini.local:4180/t/SP-595), "Write down how Reel Spinner was split out of StarCaster and log the thread's prompts": the new page [../onboarding/REEL_SPINNER.md](../onboarding/REEL_SPINNER.md), two new sections in [../ONBOARDING_A_PROJECT.md](../ONBOARDING_A_PROJECT.md), a work-log entry, and this file.

19. > Either method is acceptable. We'll typically default to terminal.
    > /close-check

    (His answer to the question the `/doc-it` report ended on: whether a secret he enters into Doppler goes in through Doppler's own page, as DOCTRINE 4.1 said, or through a Terminal command that takes it from his clipboard.)

    Led to: [SP-596](http://mac-mini.local:4180/t/SP-596), "Let a secret go into Doppler from Dane's Terminal as well as Doppler's page", which rewrites that part of [../DOCTRINE.md](../DOCTRINE.md) (section 4.1) with his words, the command and the order of its steps. The close check found nothing else that depends on the thread.
