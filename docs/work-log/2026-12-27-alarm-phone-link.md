## 2026-12-27 — Link every alarm text to the phone page

Dane's phone was still opening the main site from "Alarm on ..." texts. The
earlier fix only covered alarms whose words held a ticket's web address. Now
every alarm text ends with one link to the phone page. An alarm that opens with
a ticket's id and quoted name (such as the "claimed too often" alarm) goes
straight to that ticket there. Every other alarm, such as disk nearly full or
auto-merge switched off, goes to the phone page's front. A ticket id that only
turns up later in the words, or a word that merely looks like an id, never
picks the link. Which alarms are texted, and their wording, are unchanged.

Second send-back: the "New SQL for you to run" alarm holds the ticket's address
as `/tickets/<id>`, not `/t/<id>`, so the home-only address stayed in the text
next to the phone link. Both shapes are now taken out of the words, and a test
holds the real wording.
