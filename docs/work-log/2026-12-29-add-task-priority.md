## 2026-12-29 — Add Priority dropdown and move Suggest button on Add Task

The Add Task box now has a Priority dropdown (None, Urgent, High, Normal, Low) to the right of the Project picker. Whatever is picked is filed with the task, so a task no longer has to be filed and then changed. None files no priority, as before. The pick is saved in the browser with the title and description, so it survives a reload or a refused filing, and goes back to None once the task is filed.

The Suggest button moved down to the next row, right aligned beside the title toggle, and now reads "Suggest Tasks". While Suggest Next Tasks shows, the button stays in place and Priority is hidden, since it does not apply to suggested tasks.

A review found a restored priority made the page stop refreshing itself while the box was shut, because the page read the kept pick as someone typing. The restored pick now counts as what the dropdown was drawn with, as the title and description already did, and a test pins it. The title toggle row also lines up with the Suggest Tasks button now.
