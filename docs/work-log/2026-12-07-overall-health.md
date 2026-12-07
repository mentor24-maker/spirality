## 2026-12-07 — Show each lane's and the Mini's health in the Reporting page's Diagnostics section (#464)

The Reporting page's Diagnostics section now has **Overall Health** under the
alerts. It shows one line for the Mini's free disk, its available memory and
the tracker's copy off the Mini, then one line for each lane of each project:
Green, Amber, Red or Cannot Tell, with the last good reading.

It judges each line with the same rules the alarms use, so the page cannot say
Green while a text message says otherwise. Anything that cannot be read says
Cannot Tell. Three projects with old-style settings files (normie, pressplay
and upwork-blaster) are named that way until their files are updated.
