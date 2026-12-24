## 2026-12-23: The Suggest checkbox that looked lost

A thread run by hand from Spirality's folder on the MacBook.

1. > On the Add a Task form, I seem to have lost the suggest check box. Please look into that.

   Led to: the finding that the checkbox was left out on purpose whenever a page covers All Projects (SP-402), which became easy to run into once the Add Task bar reached the Console and Waiting on You; and three options, with always showing it recommended.

2. > Yes, file the always-show Suggest ticket. fast track it

   Led to: [SP-723](http://mac-mini.local:4180/t/SP-723), "Show the Suggest checkbox on Add Task for All Projects", filed and built by this session.

3. > Note the other recent tickets related to the Add Task form and factor those into how to handle this one. It's all one big overhaul.

   Led to: one Project picker shared by the form and the Suggest side, instead of one each, so the list in [SP-721](http://mac-mini.local:4180/t/SP-721), "On Add Task panel, add right column with recent tasks", follows the same picker; no new instruction text, in line with [SP-719](http://mac-mini.local:4180/t/SP-719), "On Add Task form, remove extraneous instructions"; and a correction to [SP-722](http://mac-mini.local:4180/t/SP-722), "Tweaks to the Tasks page", whose spec would have taken the checkbox off All Projects again.

4. > fast track SP-719, SP-721 and SP-722 too

   Led to: all three built by this session, stacked on SP-723 in that order because they change the same files: the "i" icon beside Files, the Closest to Launching column, and the green Add Task button in place of the blue bar. SP-719 no longer waits on SP-717, "Quota stops send text alarms: show a red Pipeline Offline strip with resume time instead".
