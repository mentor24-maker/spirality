## 2026-12-22 — Include Add Task bar in Tasks > Console

The Add Task bar now sits on the Console, in the same place it does on Board
and List: directly under the filter bar, above the page's content. Before, it
was only on those two, so it seemed to vanish when you clicked the Console tab.

The bar's markup used to live inside the Board and List drawing code. It now
lives in one shared function, so all three pages draw one box and cannot drift
apart. Filing from the Console keeps you on the Console and shows the "Filed"
pod. With All Projects picked, the box asks which project first and has no
Suggest side, as on Board and List. A half-typed task survives the Console's
minute redraws, the same way it does elsewhere.

Review found the Add Task box failed to draw whenever one project was picked, because a helper it needed was never imported after the markup moved. That is fixed, and a new test now checks that every helper the file calls is imported. Two smaller fixes rode along: filing from the Console no longer stops its "in 12 min" countdowns ticking, and a code comment sits above the right line again.
