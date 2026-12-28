## 2026-12-27: Can prompt-log pull requests auto-merge

1. > In terms of auto-merge, does adding the prompts and opening the pull requests sound like something that could be automerged?

   Led to: the answer that they already can. Spirality's auto-merge covers pull requests that change only tests and documents (Lane A, [SP-536](http://mac-mini.local:4180/t/SP-536)), and the prompt logs are documents. It had not been happening because auto-merge had turned itself off on December 24 at 11:01am and came back on only on December 27 at 9:06pm. Until then each one needed Dane's merge word. No rule was changed. Two tickets already in the queue cover it turning off: [SP-830](http://mac-mini.local:4180/t/SP-830), "Warn on every page when auto-merge is off", and [SP-832](http://mac-mini.local:4180/t/SP-832), "Turn auto-merge off only for its own red build".

2. > /doc-it

   Led to: [SP-841](http://mac-mini.local:4180/t/SP-841), "Add auto-merge rule to the Operator Prompts doc", which adds this file and the shipping and privacy rules in [OPERATOR_PROMPTS.md](../OPERATOR_PROMPTS.md).
