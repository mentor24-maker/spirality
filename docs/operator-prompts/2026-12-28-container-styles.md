## 2026-12-28: Container styles in Settings

1. > Re: SP-856, why don't we go ahead and generate a list of those various object groups I referred to. We can use Starcaster as a guide. But we don't have to be so robust. Just the basics for our limited scope.

   Led to: a list of six container groups (Panels, Filter Bars, Charts and Report Cards, Tables, Tiles, Dialogs and Pop-ups), each with its settings and starting values.

2. > And of course we have the Alphire UX as a guide.

   Led to: the list checked against the Alphire UX rulebook: its corner sizes, and its rule 2.7, dark borders and never light grey.

3. > yes, add it to SP-856 with the two panel backgrounds

   Led to: the list posted as a comment on [SP-856](http://mac-mini.local:4180/t/SP-856), "Add container styles in Settings". It turned out to differ from the spec he had already said "go" to, which the session had not re-read before posting.

4. > yes, keep the spec and add those two items

   Led to: the decision that SP-856's spec overrides the list wherever they differ, recorded in a comment there. The two items went into the spec: the Files Made box joins the Cards group, and a border color too faint to see is refused. Tables, tiles and hover pop-ups get no settings for now.

5. > add the faint-border rule to SP-860 too

   Led to: the same rule in the spec of [SP-860](http://mac-mini.local:4180/t/SP-860), "Add filter bar and dialog styles in Settings".

6. > add the faint-border rule to SP-852 too... still valid?

   Led to: yes, still valid, and the rule in the spec of [SP-852](http://mac-mini.local:4180/t/SP-852), "Add chart color and border options to Settings > Styles", for the chart's outer border only. The border around the bars is left out: it is white by default and only separates them.

7. > /close-check

   Led to: every ticket checked live and found queued, and this log found missing.

8. > yes

   [His answer to: "Want me to write the prompt log file and open a pull request for it in the public Spirality repository?"]

   Led to: this file.
