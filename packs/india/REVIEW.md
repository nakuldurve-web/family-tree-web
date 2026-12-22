# India pack: terms for family review

> **Status: draft. Every Marathi, Hindi and Indian English term in this pack needs native-speaker review before launch.**
> The terms were compiled from general knowledge, not from a reviewed source. Rows marked *medium* or *low* are the ones we are least sure about, but *high* rows still need a check: usage varies by region and by family, and families can override any term for themselves.

Pack: `india` 1.0.0 · variants `mr` (Marathi, default), `hi` (Hindi), `en-IN` (Indian English) · source of truth: [`src/pack.json`](src/pack.json)

## How to review

- Each row is one kinship rule. The **Path** is the relationship from you (the viewer) to the person, read left to right: `F.eB.W` is "father's elder brother's wife".
- A step written with `~` is qualified by how the person is linked: `F~step` is a father by a step link, `B~half` a half-brother, `H~former` an ex-husband, `H~engaged` a fiancé (see the qualifiers below). The **Meaning** column glosses the qualifier in brackets: "father [step link]". A `*` is any one step, glossed "any one step".
- A term followed by *(via #N `X`)* comes from a later, more general rule (row N, path `X`). For example, Marathi uses काका for both the father's elder and younger brother, so `F.eB` falls through to `F.B`.
- A dash followed by *italic text* means no rule gives that language a term; the app shows the composed description instead.
- A row whose cells are all descriptions but which has a confidence is a **describe rule** (`"describe": true`, no terms): it chooses the description on purpose, so the later, more general rules (in-law terms, say) are not used for its paths. The confidence is how sure we are that a description is right there. The engagement rules use this (see below).
- **Confidence** is per language (mr / hi / en-IN): *high*, *medium* or *low*.
- Some rules apply only when the viewer is male or female (for example, Hindi साला is a man's wife's brother). These show the condition next to the path.

To correct a term, edit `src/pack.json` and regenerate the table:

```sh
UPDATE_REVIEW=1 pnpm --filter @ft/pack-india test
```

### Review status and confidence

Each rule carries structured review metadata, the `review` field:

```json
"review": { "status": "draft", "confidence": { "mr": "low", "hi": "high", "en-IN": "high" } }
```

- `status` is `draft` for every rule today. Set it to `reviewed` once a native speaker has confirmed the rule (`"by"` can name who), or to `disputed` while a term is being discussed. The table shows the status next to the confidence once it is no longer `draft`.
- `confidence` gives *high*, *medium* or *low* for each language the rule has a term for. The table's Confidence column reads it from here (for a term that comes from another row, that row's confidence).
- The rule's `note` is a plain sentence shown to users (regional variants, why a term is uncertain). It no longer carries the confidence; older packs that wrote `needs native-speaker review (mr: low): …` in the note are still read when a rule has no `review` field.

### Path notation

| Code | Meaning | Code | Meaning |
|---|---|---|---|
| `F` / `M` / `P` | father / mother / parent (sex not recorded) | `B` / `Z` / `Sb` | brother / sister / sibling |
| `S` / `D` / `C` | son / daughter / child | `eB`, `yZ`, … | elder brother, younger sister, … (relative to the person before) |
| `H` / `W` / `Sp` | husband / wife / spouse | `Par`, `Ch`, `Sib`, `Spo` | any parent, child, sibling, spouse |

A sibling without `e`/`y` matches any age. Elder/younger comes from birth dates, else from the recorded birth order.

| Qualifier | On | Meaning |
|---|---|---|
| `~step`, `~adoptive`, `~dattak`, `~foster`, `~birth`, `~unknown` | parent, child and sibling steps | the kind of parent link; for a sibling, the link through the shared parent (`~nonbirth`: adoptive, step, foster or dattak) |
| `~half` / `~full` | sibling steps | one shared birth parent (with a different second parent recorded) / not provably half and not through a non-birth link |
| `~current` / `~former` / `~widowed` | spouse steps | the union is current / ended in divorce or annulment or was recorded as ended / ended by death |
| `~engaged` / `~married` | spouse steps | the union is an engagement / a marriage or a partnership (a union of unknown kind is neither) |

A spouse step may carry a kind and a status together: `H~engaged~former` is a broken engagement (an engagement recorded as ended or annulled), `W~married~current` a current marriage. A step without a qualifier matches any link kind, status or kind of union, and a separated couple, or one whose status is unknown, matches only unqualified steps. A qualified rule comes before the plain rule for the same path (`F~step` before `F`), because the first matching rule wins.

Because a plain `H` also matches an engagement, and `H~former` a broken one, the engagement rules come first in the pack.

## Kinship terms

<!-- BEGIN GENERATED TABLE -->
| # | Path | Meaning | Marathi (mr) | Hindi (hi) | Indian English (en-IN) | Confidence (mr / hi / en-IN) | Notes |
|---|---|---|---|---|---|---|---|
| 1 | `Spo~engaged~former` | ex-fiancé(e) [broken engagement] | — *माजी होणारा जोडीदार* | — *पूर्व मंगेतर* | — *ex-fiancé(e)* | low / medium / high | A broken engagement (recorded as ended or annulled) is not a former marriage: the app shows the description, माजी होणारा नवरा / पूर्व मंगेतर / ex-fiancé, never माजी पती or ex-husband. |
| 2 | `H~engaged` | fiancé [engagement] | होणारा नवरा | मंगेतर | fiancé | medium / high / high | The man the viewer is engaged to (साखरपुडा, सगाई), not yet a husband. Marathi: the everyday होणारा नवरा; the formal वाग्दत्त वर is the written word, and होणारा पती would match the pack's पती. |
| 3 | `W~engaged` | fiancée [engagement] | होणारी बायको | मंगेतर | fiancée | medium / high / high | The woman the viewer is engaged to, not yet a wife. Marathi: the everyday होणारी बायको; the formal वाग्दत्त वधू is the written word, and होणारी पत्नी would match the pack's पत्नी. |
| 4 | `Sp~engaged` | fiancé(e) [engagement] | होणारा जोडीदार | मंगेतर | fiancé(e) | low / high / medium | A fiancé or fiancée whose sex is not recorded. Hindi मंगेतर serves for both; Marathi and English have no neutral word. |
| 5 | `Spo~engaged.*` | fiancé(e)'s parent [fiancé(e): engagement; parent: any one step] | — *होणाऱ्या जोडीदाराचे पालक* | — *मंगेतर के माता/पिता* | — *fiancé(e)'s parent* | medium / medium / high | No in-law or step terms through an engagement: a fiancé(e)'s parents, siblings and children are described (होणाऱ्या नवऱ्याची आई, मंगेतर की माँ, fiancé's mother), not called सासू, दीर or mother-in-law. Many families start using in-law words at the engagement. |
| 6 | `*.Spo~engaged` | parent's fiancé(e) [fiancé(e): engagement; parent: any one step] | — *पालकांचा होणारा जोडीदार* | — *माता/पिता का मंगेतर* | — *parent's fiancé(e)* | medium / medium / high | A relative's fiancé(e) is described (भावाची होणारी बायको, बेटी का मंगेतर, son's fiancée), not called वहिनी, जावई, son-in-law or stepmother. Families often say होणारी वहिनी or भाभी after the engagement. |
| 7 | `Spo~engaged.*.*` | fiancé(e)'s parent's parent [fiancé(e): engagement; parent: any one step] | — *होणाऱ्या जोडीदाराच्या पालकांचे पालक* | — *मंगेतर के माता/पिता के माता/पिता* | — *fiancé(e)'s parent's parent* | medium / medium / high | As for a fiancé(e)'s parents and siblings: their spouses and children are described (होणाऱ्या नवऱ्याच्या भावाची पत्नी), not called जाऊ or co-sister. |
| 8 | `*.Spo~engaged.*` | parent's fiancé(e)'s parent [fiancé(e): engagement; parent: any one step] | — *पालकांच्या होणाऱ्या जोडीदाराचे पालक* | — *माता/पिता के मंगेतर के माता/पिता* | — *parent's fiancé(e)'s parent* | medium / medium / high | A relative's fiancé(e)'s parents and children are described (मुलीच्या होणाऱ्या नवऱ्याचे वडील), not called व्याही, समधी or stepbrother. |
| 9 | `*.*.Spo~engaged` | parent's parent's fiancé(e) [fiancé(e): engagement; parent: any one step] | — *पालकांच्या पालकांचा होणारा जोडीदार* | — *माता/पिता के माता/पिता का मंगेतर* | — *parent's parent's fiancé(e)* | medium / medium / high | An uncle's, aunt's or cousin's fiancé(e) is described (वडिलांच्या भावाची होणारी बायको, father's brother's fiancée), not called काकू or मामी. |
| 10 | `*.*.*.Spo~engaged` | parent's parent's parent's fiancé(e) [fiancé(e): engagement; parent: any one step] | — *पालकांच्या पालकांच्या पालकांचा होणारा जोडीदार* | — *माता/पिता के माता/पिता के माता/पिता का मंगेतर* | — *parent's parent's parent's fiancé(e)* | medium / medium / high | A grand-uncle's or cousin's fiancé(e) is described, not called आजी or वहिनी (the pack's longest rules have four steps). |
| 11 | `F~step` | father [step link] | सावत्र वडील | सौतेले पिता | stepfather | high / high / high | A father by a step link. A mother's husband who is not linked as a parent is reached as M.H and has the same words. |
| 12 | `M~step` | mother [step link] | सावत्र आई | सौतेली माँ | stepmother | high / high / high | A mother by a step link. A father's wife who is not linked as a parent is reached as F.W and has the same words. |
| 13 | `P~step` | parent [step link] | सावत्र पालक | सौतेले माता/पिता | step-parent | medium / low / high | A step-parent whose sex is not recorded; Hindi has no single neutral word. |
| 14 | `F~foster` | father [foster link] | बाबा (via #17 `F`) | पिताजी (via #17 `F`) | foster father | high / high / high | Marathi and Hindi keep बाबा and पिताजी: children usually call foster parents by the family words. Reviewers may suggest a Marathi or Hindi word. |
| 15 | `M~foster` | mother [foster link] | आई (via #18 `M`) | माँ (via #18 `M`) | foster mother | high / high / high | Marathi and Hindi keep आई and माँ (see the foster father). |
| 16 | `P~foster` | parent [foster link] | — *पालक* | — *माता/पिता* | foster parent | — / — / high | A foster parent whose sex is not recorded. |
| 17 | `F` | father | बाबा | पिताजी | father | high / high / high | Address words vary by family (Marathi: वडील is the formal word, also पप्पा, अण्णा; Hindi: पापा, बाबूजी); families can override. An adoptive or dattak father is simply the father. |
| 18 | `M` | mother | आई | माँ | mother | high / high / high | An adoptive or dattak mother is simply the mother. |
| 19 | `F.F` | father's father | आजोबा (via #23 `Par.F`) | दादा | paternal grandfather | high / high / high |  |
| 20 | `F.M` | father's mother | आजी (via #24 `Par.M`) | दादी | paternal grandmother | high / high / high |  |
| 21 | `M.F` | mother's father | आजोबा (via #23 `Par.F`) | नाना | maternal grandfather | high / high / high |  |
| 22 | `M.M` | mother's mother | आजी (via #24 `Par.M`) | नानी | maternal grandmother | high / high / high |  |
| 23 | `Par.F` | parent's father | आजोबा | — *माता/पिता का पिता* | grandfather | high / — / high |  |
| 24 | `Par.M` | parent's mother | आजी | — *माता/पिता की माँ* | grandmother | high / — / high |  |
| 25 | `F.F.F` | father's father's father | पणजोबा (via #33 `Par.Par.F`) | परदादा | paternal great-grandfather | high / high / high |  |
| 26 | `F.F.M` | father's father's mother | पणजी (via #34 `Par.Par.M`) | परदादी | paternal great-grandmother | high / high / high |  |
| 27 | `F.M.F` | father's mother's father | पणजोबा (via #33 `Par.Par.F`) | परदादा | paternal great-grandfather | high / medium / high | Some families say परनाना (the father's नाना) for the father's mother's father. |
| 28 | `F.M.M` | father's mother's mother | पणजी (via #34 `Par.Par.M`) | परदादी | paternal great-grandmother | high / medium / high | Some families say परनानी (the father's नानी) for the father's mother's mother. |
| 29 | `M.F.F` | mother's father's father | पणजोबा (via #33 `Par.Par.F`) | परनाना | maternal great-grandfather | high / high / high |  |
| 30 | `M.F.M` | mother's father's mother | पणजी (via #34 `Par.Par.M`) | परनानी | maternal great-grandmother | high / high / high |  |
| 31 | `M.M.F` | mother's mother's father | पणजोबा (via #33 `Par.Par.F`) | परनाना | maternal great-grandfather | high / medium / high | Hindi has no separate word for the mother's mother's father; परनाना is assumed. |
| 32 | `M.M.M` | mother's mother's mother | पणजी (via #34 `Par.Par.M`) | परनानी | maternal great-grandmother | high / medium / high | Hindi has no separate word for the mother's mother's mother; परनानी is assumed. |
| 33 | `Par.Par.F` | parent's parent's father | पणजोबा | — *माता/पिता के माता/पिता का पिता* | great-grandfather | high / — / high |  |
| 34 | `Par.Par.M` | parent's parent's mother | पणजी | — *माता/पिता के माता/पिता की माँ* | great-grandmother | high / — / high |  |
| 35 | `Par.Par.Par.F` | parent's parent's parent's father | निपणजोबा | — *माता/पिता के माता/पिता के माता/पिता का पिता* | — *parent's parent's parent's father* | medium / — / — | A great-grandparent's father. खापरपणजोबा is also used; sources disagree whether it means this generation or the one above. |
| 36 | `Par.Par.Par.M` | parent's parent's parent's mother | निपणजी | — *माता/पिता के माता/पिता के माता/पिता की माँ* | — *parent's parent's parent's mother* | medium / — / — | A great-grandparent's mother. खापरपणजी is also used (see निपणजोबा). |
| 37 | `F.F.B` | father's father's brother | चुलत आजोबा | दादा | grand-uncle (grandfather's brother) | medium / medium / medium | A grandfather's brother is usually called by the grandfather word, often qualified (बड़े/छोटे दादा). Marathi: चुलत आजोबा tells him apart from one's own grandfather; people address him as आजोबा. |
| 38 | `F.F.B.W` | father's father's brother's wife | चुलत आजी | दादी | grand-aunt (grandfather's brother's wife) | medium / medium / medium | Usually called by the grandmother word, often qualified. Marathi: चुलत आजी, addressed as आजी. |
| 39 | `M.F.B` | mother's father's brother | चुलत आजोबा | नाना | grand-uncle (grandfather's brother) | medium / medium / medium | A maternal grandfather's brother is usually called by the grandfather word. Marathi: चुलत आजोबा, as on the father's side. |
| 40 | `M.F.B.W` | mother's father's brother's wife | चुलत आजी | नानी | grand-aunt (grandfather's brother's wife) | medium / medium / medium | Usually called by the grandmother word. Marathi: चुलत आजी, as on the father's side. |
| 41 | `Par.F.Z` | parent's father's sister | आत्याआजी | — *माता/पिता के पिता की बहन* | — *parent's father's sister* | medium / — / — | A grandfather's sister, the आत्या of one's father or mother; also written आत्या आजी. Addressed as आजी. |
| 42 | `Par.M.B` | parent's mother's brother | मामेआजोबा | — *माता/पिता की माँ का भाई* | — *parent's mother's brother* | medium / — / — | A grandmother's brother, the मामा of one's father or mother; also written मामे आजोबा. Addressed as आजोबा. |
| 43 | `Par.M.Z` | parent's mother's sister | मावसआजी | — *माता/पिता की माँ की बहन* | — *parent's mother's sister* | medium / — / — | A grandmother's sister, the मावशी of one's father or mother; also written मावस आजी. Addressed as आजी. |
| 44 | `F.eB` | father's elder brother | काका (via #46 `F.B`) | ताऊ | uncle (father's elder brother) | high / high / high |  |
| 45 | `F.yB` | father's younger brother | काका (via #46 `F.B`) | चाचा | uncle (father's younger brother) | high / high / high |  |
| 46 | `F.B` | father's brother | काका | ताऊ/चाचा | uncle (father's brother) | high / high / high | Used when the uncle's age relative to the father is unknown: Hindi shows both words until birth order is entered. Marathi uses काका for all of the father's brothers (families may qualify: मोठे काका, धाकटे काका). |
| 47 | `F.eB.W` | father's elder brother's wife | काकू (via #49 `F.B.W`) | ताई | aunt (father's elder brother's wife) | high / high / high |  |
| 48 | `F.yB.W` | father's younger brother's wife | काकू (via #49 `F.B.W`) | चाची | aunt (father's younger brother's wife) | high / high / high |  |
| 49 | `F.B.W` | father's brother's wife | काकू | ताई/चाची | aunt (father's brother's wife) | high / high / high | Used when the uncle's age relative to the father is unknown: Hindi shows both words until birth order is entered. Marathi uses काकू for the wife of any of the father's brothers. |
| 50 | `F.Z` | father's sister | आत्या | बुआ | aunt (father's sister) | high / high / high |  |
| 51 | `F.Z.H` | father's sister's husband | काका | फूफा | uncle (father's sister's husband) | medium / high / high | काका and मामा are both used across Maharashtra for the father's sister's husband; आतोबा is also used. |
| 52 | `M.B` | mother's brother | मामा | मामा | uncle (mother's brother) | high / high / high |  |
| 53 | `M.B.W` | mother's brother's wife | मामी | मामी | aunt (mother's brother's wife) | high / high / high |  |
| 54 | `M.Z` | mother's sister | मावशी | मौसी | aunt (mother's sister) | high / high / high |  |
| 55 | `M.Z.H` | mother's sister's husband | काका | मौसा | uncle (mother's sister's husband) | low / high / high | काका is a common address for the mother's sister's husband; मावसा and मावसोबा are also used. |
| 56 | `B~step` | brother [step link] | सावत्र भाऊ | सौतेला भाई | stepbrother | high / high / high | A brother through a step link to the shared parent (a step-parent's own son, or a parent's step-linked son), elder or younger. The same words as a stepbrother reached through the parents' marriage (Par.Spo.S). |
| 57 | `Z~step` | sister [step link] | सावत्र बहीण | सौतेली बहन | stepsister | high / high / high | A sister through a step link to the shared parent, elder or younger. The same words as Par.Spo.D. |
| 58 | `Sb~step` | sibling [step link] | सावत्र भावंड | सौतेले भाई/बहन | stepsibling | medium / low / high | A stepsibling through a step link whose sex is not recorded. |
| 59 | `B~foster` | brother [foster link] | भाऊ (via #67 `B`) | भाई (via #67 `B`) | foster brother | high / high / high | A brother through a foster link. Marathi and Hindi keep the family words (दादा, भाऊ; भैया, भाई). |
| 60 | `Z~foster` | sister [foster link] | बहीण (via #70 `Z`) | बहन (via #70 `Z`) | foster sister | high / high / high | A sister through a foster link. Marathi and Hindi keep the family words. |
| 61 | `Sb~foster` | sibling [foster link] | भावंड (via #71 `Sb`) | — *भाई/बहन* | foster sibling | high / — / high | A sibling through a foster link whose sex is not recorded. |
| 62 | `B~half` | brother [half] | सावत्र भाऊ | सौतेला भाई | half-brother | medium / medium / high | A brother through one shared birth parent, elder or younger. Marathi and Hindi use the stepbrother words; many families simply say भाऊ / भाई. |
| 63 | `Z~half` | sister [half] | सावत्र बहीण | सौतेली बहन | half-sister | medium / medium / high | A sister through one shared birth parent, elder or younger. Marathi and Hindi use the stepsister words; many families simply say बहीण / बहन. |
| 64 | `Sb~half` | sibling [half] | सावत्र भावंड | सौतेले भाई/बहन | half-sibling | medium / low / high | A half-sibling whose sex is not recorded. |
| 65 | `eB` | elder brother | दादा | भैया | elder brother | high / high / high |  |
| 66 | `yB` | younger brother | धाकटा भाऊ | छोटा भाई | younger brother | high / high / high |  |
| 67 | `B` | brother | भाऊ | भाई | brother | high / high / high |  |
| 68 | `eZ` | elder sister | ताई | दीदी | elder sister | high / high / high |  |
| 69 | `yZ` | younger sister | धाकटी बहीण | छोटी बहन | younger sister | high / high / high |  |
| 70 | `Z` | sister | बहीण | बहन | sister | high / high / high |  |
| 71 | `Sb` | sibling | भावंड | — *भाई/बहन* | sibling | high / — / high |  |
| 72 | `eB.W` | elder brother's wife | वहिनी | भाभी | sister-in-law (brother's wife) (via #74 `B.W`) | high / high / high |  |
| 73 | `yB.W` (viewer male) | younger brother's wife | भावजय (via #74 `B.W`) | बहू | sister-in-law (brother's wife) (via #74 `B.W`) | medium / low / high | An elder brother traditionally treats his younger brother's wife as a बहू; regional words include भयहू and भावज, and many families use her name. |
| 74 | `B.W` | brother's wife | भावजय | भाभी | sister-in-law (brother's wife) | medium / medium / high | भाभी is certain for an elder brother's wife and usual from sisters for any brother's wife; भावजय is the general Marathi word, वहिनी the usual address. |
| 75 | `eZ.H` | elder sister's husband | — *मोठ्या बहिणीचा पती* | जीजा | brother-in-law (sister's husband) (via #79 `Z.H`) | — / high / high |  |
| 76 | `yZ.H` | younger sister's husband | — *धाकट्या बहिणीचा पती* | बहनोई | brother-in-law (sister's husband) (via #79 `Z.H`) | — / medium / high | जीजा is mainly for an elder sister's husband; बहनोई is the general word. |
| 77 | `Z.H` (viewer male) | sister's husband | मेहुणा | जीजा (via #79 `Z.H`) | brother-in-law (sister's husband) (via #79 `Z.H`) | medium / medium / high | मेहुणा is reciprocal between a man and his wife's brother; दाजी is a common address in some regions. |
| 78 | `Z.H` (viewer female) | sister's husband | भाऊजी | जीजा (via #79 `Z.H`) | brother-in-law (sister's husband) (via #79 `Z.H`) | low / medium / high | Used for a woman's sister's husband; दाजी and जिजाजी are also used. |
| 79 | `Z.H` | sister's husband | — *बहिणीचा पती* | जीजा | brother-in-law (sister's husband) | — / medium / high | Used when the sister's age is unknown. |
| 80 | `H~former` | husband [former marriage] | माजी पती | पूर्व पति | ex-husband | high / high / high | A marriage that ended in divorce or annulment, or a union recorded as ended. |
| 81 | `W~former` | wife [former marriage] | माजी पत्नी | पूर्व पत्नी | ex-wife | high / high / high | A marriage that ended in divorce or annulment, or a union recorded as ended. |
| 82 | `Sp~former` | spouse [former marriage] | माजी जोडीदार | पूर्व जीवनसाथी | ex-spouse | medium / medium / high | A former spouse whose sex is not recorded. |
| 83 | `H` | husband | पती | पति | husband | high / high / high | A marriage ended by death keeps its word: a late husband is still पती / पति. |
| 84 | `W` | wife | पत्नी | पत्नी | wife | high / high / high | A marriage ended by death keeps its word: a late wife is still पत्नी. |
| 85 | `Sp` | spouse | जोडीदार | जीवनसाथी | spouse | medium / medium / high | Neutral words for a spouse whose sex is not recorded. |
| 86 | `H~current.W~current` (viewer female) | husband's wife [husband: current marriage; wife: current marriage] | सवत | सौतन | co-wife | high / high / high | Only when both marriages are recorded as current. A first marriage that ended by death or divorce must be recorded so, or the earlier wife is shown as a co-wife. |
| 87 | `H~former.W~former` | husband's wife [husband: former marriage; wife: former marriage] | माजी पतीची माजी पत्नी | पूर्व पति की पूर्व पत्नी | ex-husband's ex-wife | medium / medium / high | Both marriages ended. Descriptive: Marathi and Hindi have no single word for this. |
| 88 | `H~former.W` | husband's wife [husband: former marriage] | माजी पतीची पत्नी | पूर्व पति की पत्नी | ex-husband's wife | medium / medium / high | Descriptive: Marathi and Hindi have no single word for this. |
| 89 | `H.W~former` | husband's wife [wife: former marriage] | पतीची माजी पत्नी | पति की पूर्व पत्नी | husband's ex-wife | medium / medium / high | Descriptive: Marathi and Hindi have no single word for this. |
| 90 | `W~former.H~former` | wife's husband [wife: former marriage; husband: former marriage] | माजी पत्नीचा माजी पती | पूर्व पत्नी का पूर्व पति | ex-wife's ex-husband | medium / medium / high | Both marriages ended. Descriptive: Marathi and Hindi have no single word for this. |
| 91 | `W~former.H` | wife's husband [wife: former marriage] | माजी पत्नीचा पती | पूर्व पत्नी का पति | ex-wife's husband | medium / medium / high | Descriptive: Marathi and Hindi have no single word for this. |
| 92 | `W.H~former` | wife's husband [husband: former marriage] | पत्नीचा माजी पती | पत्नी का पूर्व पति | wife's ex-husband | medium / medium / high | Descriptive: Marathi and Hindi have no single word for this. |
| 93 | `Spo.F` | spouse's father | सासरे | ससुर | father-in-law | high / high / high |  |
| 94 | `Spo.M` | spouse's mother | सासू | सास | mother-in-law | high / high / high |  |
| 95 | `W.B` (viewer male) | wife's brother | मेहुणा | साला | brother-in-law (via #101 `Spo.B`) | high / high / high | साला is the kinship word but is also a common insult; many families say साले साहब or use the name. |
| 96 | `W.Z` (viewer male) | wife's sister | मेव्हणी | साली | sister-in-law (via #102 `Spo.Z`) | high / high / high | मेहुणी is an equally common Marathi spelling. |
| 97 | `H.eB` (viewer female) | husband's elder brother | दीर (via #99 `H.B`) | जेठ | brother-in-law (via #101 `Spo.B`) | medium / high / high |  |
| 98 | `H.yB` (viewer female) | husband's younger brother | दीर | देवर | brother-in-law (via #101 `Spo.B`) | high / high / high |  |
| 99 | `H.B` (viewer female) | husband's brother | दीर | जेठ/देवर | brother-in-law (via #101 `Spo.B`) | medium / high / high | दीर is certain for the husband's younger brother; for an elder brother families also say मोठे दीर or भाऊजी. Hindi shows both words until birth order is entered. |
| 100 | `H.Z` (viewer female) | husband's sister | नणंद | ननद | sister-in-law (via #102 `Spo.Z`) | high / high / high |  |
| 101 | `Spo.B` | spouse's brother | — *जोडीदाराचा भाऊ* | — *जीवनसाथी का भाई* | brother-in-law | — / — / high |  |
| 102 | `Spo.Z` | spouse's sister | — *जोडीदाराची बहीण* | — *जीवनसाथी की बहन* | sister-in-law | — / — / high |  |
| 103 | `W.Z.H` (viewer male) | wife's sister's husband | साडू | साढ़ू | co-brother (via #109 `W.Z.H`) | high / high / high |  |
| 104 | `W.B.W` (viewer male) | wife's brother's wife | — *पत्नीच्या भावाची पत्नी* | सलहज | sister-in-law (via #111 `Spo.B.W`) | — / medium / high | सलहज is the kinship word; many families address her as भाभी or by name. |
| 105 | `H.eB.W` (viewer female) | husband's elder brother's wife | जाऊ (via #107 `H.B.W`) | जेठानी | co-sister (via #110 `H.B.W`) | high / high / high |  |
| 106 | `H.yB.W` (viewer female) | husband's younger brother's wife | जाऊ (via #107 `H.B.W`) | देवरानी | co-sister (via #110 `H.B.W`) | high / high / high |  |
| 107 | `H.B.W` (viewer female) | husband's brother's wife | जाऊ | जेठानी/देवरानी | co-sister (via #110 `H.B.W`) | high / high / high | Marathi uses जाऊ for the wife of an elder or younger brother of the husband; Hindi shows both words until birth order is entered. |
| 108 | `H.Z.H` (viewer female) | husband's sister's husband | — *पतीच्या बहिणीचा पती* | ननदोई | brother-in-law (via #112 `Spo.Z.H`) | — / medium / high | ननदोई is the kinship word; many families address him as जीजाजी. |
| 109 | `W.Z.H` (viewer male) | wife's sister's husband | साडू (via #103 `W.Z.H`) | साढ़ू (via #103 `W.Z.H`) | co-brother | high / high / high |  |
| 110 | `H.B.W` (viewer female) | husband's brother's wife | जाऊ (via #107 `H.B.W`) | जेठानी/देवरानी (via #107 `H.B.W`) | co-sister | high / high / high |  |
| 111 | `Spo.B.W` | spouse's brother's wife | — *जोडीदाराच्या भावाची पत्नी* | — *जीवनसाथी के भाई की पत्नी* | sister-in-law | — / — / high |  |
| 112 | `Spo.Z.H` | spouse's sister's husband | — *जोडीदाराच्या बहिणीचा पती* | — *जीवनसाथी की बहन का पति* | brother-in-law | — / — / high |  |
| 113 | `S~step` | son [step link] | सावत्र मुलगा | सौतेला बेटा | stepson | high / high / high | A son by a step link. A spouse's son who is not linked as a child is reached as Spo.S and has the same words. |
| 114 | `D~step` | daughter [step link] | सावत्र मुलगी | सौतेली बेटी | stepdaughter | high / high / high | A daughter by a step link. A spouse's daughter who is not linked as a child is reached as Spo.D and has the same words. |
| 115 | `C~step` | child [step link] | सावत्र अपत्य | सौतेली संतान | stepchild | medium / medium / high | A stepchild whose sex is not recorded. |
| 116 | `S~foster` | son [foster link] | मुलगा (via #119 `S`) | बेटा (via #119 `S`) | foster son | high / high / high | Marathi and Hindi keep मुलगा and बेटा (see the foster father). |
| 117 | `D~foster` | daughter [foster link] | मुलगी (via #120 `D`) | बेटी (via #120 `D`) | foster daughter | high / high / high | Marathi and Hindi keep मुलगी and बेटी (see the foster father). |
| 118 | `C~foster` | child [foster link] | अपत्य (via #121 `C`) | संतान (via #121 `C`) | foster child | high / high / high | A foster child whose sex is not recorded. |
| 119 | `S` | son | मुलगा | बेटा | son | high / high / high |  |
| 120 | `D` | daughter | मुलगी | बेटी | daughter | high / high / high |  |
| 121 | `C` | child | अपत्य | संतान | child | high / high / high |  |
| 122 | `S.W` | son's wife | सून | बहू | daughter-in-law | high / high / high |  |
| 123 | `D.H` | daughter's husband | जावई | दामाद | son-in-law | high / high / high |  |
| 124 | `Ch.Spo.F` | child's spouse's father | व्याही | समधी | child's father-in-law | high / high / medium | Indian English often borrows samdhi / vyahi. |
| 125 | `Ch.Spo.M` | child's spouse's mother | विहीण | समधन | child's mother-in-law | high / high / medium | Indian English often borrows samdhan / vihin. |
| 126 | `H~former.S` | husband's son [husband: former marriage] | माजी पतीचा मुलगा | पूर्व पति का बेटा | ex-husband's son | medium / medium / high | Not a stepson: the ex-husband's son by another partner. Descriptive. |
| 127 | `H~former.D` | husband's daughter [husband: former marriage] | माजी पतीची मुलगी | पूर्व पति की बेटी | ex-husband's daughter | medium / medium / high | Not a stepdaughter: the ex-husband's daughter by another partner. Descriptive. |
| 128 | `W~former.S` | wife's son [wife: former marriage] | माजी पत्नीचा मुलगा | पूर्व पत्नी का बेटा | ex-wife's son | medium / medium / high | Not a stepson: the ex-wife's son by another partner. Descriptive. |
| 129 | `W~former.D` | wife's daughter [wife: former marriage] | माजी पत्नीची मुलगी | पूर्व पत्नी की बेटी | ex-wife's daughter | medium / medium / high | Not a stepdaughter: the ex-wife's daughter by another partner. Descriptive. |
| 130 | `Sp~former.S` | spouse's son [spouse: former marriage] | माजी जोडीदाराचा मुलगा | पूर्व जीवनसाथी का बेटा | ex-spouse's son | medium / medium / high | Not a stepson: a former spouse's son by another partner. Descriptive. |
| 131 | `Sp~former.D` | spouse's daughter [spouse: former marriage] | माजी जोडीदाराची मुलगी | पूर्व जीवनसाथी की बेटी | ex-spouse's daughter | medium / medium / high | Not a stepdaughter: a former spouse's daughter by another partner. Descriptive. |
| 132 | `Spo.S` | spouse's son | सावत्र मुलगा | सौतेला बेटा | stepson | high / high / high |  |
| 133 | `Spo.D` | spouse's daughter | सावत्र मुलगी | सौतेली बेटी | stepdaughter | high / high / high |  |
| 134 | `S.S` | son's son | नातू (via #138 `Ch.S`) | पोता | grandson (via #138 `Ch.S`) | high / high / high |  |
| 135 | `S.D` | son's daughter | नात (via #139 `Ch.D`) | पोती | granddaughter (via #139 `Ch.D`) | high / high / high |  |
| 136 | `D.S` | daughter's son | नातू (via #138 `Ch.S`) | नाती | grandson (via #138 `Ch.S`) | high / high / high |  |
| 137 | `D.D` | daughter's daughter | नात (via #139 `Ch.D`) | नातिन | granddaughter (via #139 `Ch.D`) | high / high / high |  |
| 138 | `Ch.S` | child's son | नातू | — *संतान का बेटा* | grandson | high / — / high |  |
| 139 | `Ch.D` | child's daughter | नात | — *संतान की बेटी* | granddaughter | high / — / high |  |
| 140 | `Ch.C` | child's child | नातवंड | — *संतान की संतान* | grandchild | high / — / high |  |
| 141 | `Ch.S.W` | child's son's wife | नातसून | — *संतान के बेटे की पत्नी* | — *child's son's wife* | high / — / — | A grandson's wife. |
| 142 | `Ch.D.H` | child's daughter's husband | नातजावई | — *संतान की बेटी का पति* | — *child's daughter's husband* | medium / — / — | A granddaughter's husband. |
| 143 | `S.S.S` | son's son's son | पणतू (via #145 `Ch.Ch.S`) | परपोता | great-grandson (via #145 `Ch.Ch.S`) | high / high / high |  |
| 144 | `S.S.D` | son's son's daughter | पणती (via #146 `Ch.Ch.D`) | परपोती | great-granddaughter (via #146 `Ch.Ch.D`) | high / high / high |  |
| 145 | `Ch.Ch.S` | child's child's son | पणतू | — *संतान की संतान का बेटा* | great-grandson | high / — / high |  |
| 146 | `Ch.Ch.D` | child's child's daughter | पणती | — *संतान की संतान की बेटी* | great-granddaughter | high / — / high |  |
| 147 | `B.S` (viewer female) | brother's son | भाचा | भतीजा (via #151 `B.S`) | nephew (brother's son) (via #151 `B.S`) | medium / high / high | In Marathi a woman's brother's son is her भाचा (आत्या and भाचा); a man's is his पुतण्या (काका and पुतण्या). |
| 148 | `B.D` (viewer female) | brother's daughter | भाची | भतीजी (via #152 `B.D`) | niece (brother's daughter) (via #152 `B.D`) | medium / high / high | In Marathi a woman's brother's daughter is her भाची; a man's is his पुतणी. |
| 149 | `B.S` (viewer male) | brother's son | पुतण्या | भतीजा (via #151 `B.S`) | nephew (brother's son) (via #151 `B.S`) | high / high / high |  |
| 150 | `B.D` (viewer male) | brother's daughter | पुतणी | भतीजी (via #152 `B.D`) | niece (brother's daughter) (via #152 `B.D`) | high / high / high |  |
| 151 | `B.S` | brother's son | — *भावाचा मुलगा* | भतीजा | nephew (brother's son) | — / high / high |  |
| 152 | `B.D` | brother's daughter | — *भावाची मुलगी* | भतीजी | niece (brother's daughter) | — / high / high |  |
| 153 | `Z.S` | sister's son | भाचा | भांजा | nephew (sister's son) | high / high / high |  |
| 154 | `Z.D` | sister's daughter | भाची | भांजी | niece (sister's daughter) | high / high / high |  |
| 155 | `H.B.S` (viewer female) | husband's brother's son | पुतण्या | भतीजा | nephew (via #163 `Spo.Sib.S`) | high / high / high |  |
| 156 | `H.B.D` (viewer female) | husband's brother's daughter | पुतणी | भतीजी | niece (via #164 `Spo.Sib.D`) | high / high / high |  |
| 157 | `H.Z.S` (viewer female) | husband's sister's son | भाचा | भांजा | nephew (via #163 `Spo.Sib.S`) | high / high / high |  |
| 158 | `H.Z.D` (viewer female) | husband's sister's daughter | भाची | भांजी | niece (via #164 `Spo.Sib.D`) | high / high / high |  |
| 159 | `W.Z.S` (viewer male) | wife's sister's son | भाचा | भांजा | nephew (via #163 `Spo.Sib.S`) | low / medium / high | A husband usually uses his wife's word for her sister's son. |
| 160 | `W.Z.D` (viewer male) | wife's sister's daughter | भाची | भांजी | niece (via #164 `Spo.Sib.D`) | low / medium / high | A husband usually uses his wife's word for her sister's daughter. |
| 161 | `W.B.S` (viewer male) | wife's brother's son | भाचा | भतीजा | nephew (via #163 `Spo.Sib.S`) | low / medium / high | A husband usually uses his wife's word for her brother's son. |
| 162 | `W.B.D` (viewer male) | wife's brother's daughter | भाची | भतीजी | niece (via #164 `Spo.Sib.D`) | low / medium / high | A husband usually uses his wife's word for her brother's daughter. |
| 163 | `Spo.Sib.S` | spouse's sibling's son | — *जोडीदाराच्या भावंडाचा मुलगा* | — *जीवनसाथी के भाई/बहन का बेटा* | nephew | — / — / high |  |
| 164 | `Spo.Sib.D` | spouse's sibling's daughter | — *जोडीदाराच्या भावंडाची मुलगी* | — *जीवनसाथी के भाई/बहन की बेटी* | niece | — / — / high |  |
| 165 | `Sib.S` | sibling's son | — *भावंडाचा मुलगा* | — *भाई/बहन का बेटा* | nephew | — / — / high |  |
| 166 | `Sib.D` | sibling's daughter | — *भावंडाची मुलगी* | — *भाई/बहन की बेटी* | niece | — / — / high |  |
| 167 | `F.B.S` | father's brother's son | चुलत भाऊ | चचेरा भाई | cousin brother (via #175 `Par.Sib.S`) | high / high / high |  |
| 168 | `F.B.D` | father's brother's daughter | चुलत बहीण | चचेरी बहन | cousin sister (via #176 `Par.Sib.D`) | high / high / high |  |
| 169 | `F.Z.S` | father's sister's son | आतेभाऊ | फुफेरा भाई | cousin brother (via #175 `Par.Sib.S`) | high / high / high | आत्येभाऊ is an equally common Marathi spelling. |
| 170 | `F.Z.D` | father's sister's daughter | आतेबहीण | फुफेरी बहन | cousin sister (via #176 `Par.Sib.D`) | high / high / high | आत्येबहीण is an equally common Marathi spelling. |
| 171 | `M.B.S` | mother's brother's son | मामेभाऊ | ममेरा भाई | cousin brother (via #175 `Par.Sib.S`) | high / high / high |  |
| 172 | `M.B.D` | mother's brother's daughter | मामेबहीण | ममेरी बहन | cousin sister (via #176 `Par.Sib.D`) | high / high / high |  |
| 173 | `M.Z.S` | mother's sister's son | मावसभाऊ | मौसेरा भाई | cousin brother (via #175 `Par.Sib.S`) | high / high / high |  |
| 174 | `M.Z.D` | mother's sister's daughter | मावसबहीण | मौसेरी बहन | cousin sister (via #176 `Par.Sib.D`) | high / high / high |  |
| 175 | `Par.Sib.S` | parent's sibling's son | — *पालकांच्या भावंडाचा मुलगा* | — *माता/पिता के भाई/बहन का बेटा* | cousin brother | — / — / high |  |
| 176 | `Par.Sib.D` | parent's sibling's daughter | — *पालकांच्या भावंडाची मुलगी* | — *माता/पिता के भाई/बहन की बेटी* | cousin sister | — / — / high |  |
| 177 | `Par.Sib.C` | parent's sibling's child | — *पालकांच्या भावंडाचे अपत्य* | — *माता/पिता के भाई/बहन की संतान* | cousin | — / — / high |  |
| 178 | `Par.Sib.S.W` | parent's sibling's son's wife | वहिनी | भाभी | sister-in-law (cousin brother's wife) | medium / medium / high | A cousin brother's wife is usually addressed like an elder brother's wife. |
| 179 | `Par.Sib.D.H` | parent's sibling's daughter's husband | — *पालकांच्या भावंडाच्या मुलीचा पती* | जीजा | brother-in-law (cousin sister's husband) | — / medium / high | A cousin sister's husband is usually addressed like a sister's husband. |
| 180 | `F.F.B.S.S` | father's father's brother's son's son | चुलत चुलत भाऊ | — *दादा के भाई का पोता* | — *grandfather's brother's grandson* | high / — / — | The son of the father's चुलत भाऊ, elder or younger. Other second cousins are described. |
| 181 | `F.F.B.S.D` | father's father's brother's son's daughter | चुलत चुलत बहीण | — *दादा के भाई की पोती* | — *grandfather's brother's granddaughter* | high / — / — | The daughter of the father's चुलत भाऊ, elder or younger. Other second cousins are described. |
| 182 | `F.W~former` | father's wife [wife: former marriage] | वडिलांची माजी पत्नी | पिता की पूर्व पत्नी | father's ex-wife | medium / medium / high | Not a stepmother: the father's former wife. Descriptive. |
| 183 | `M.H~former` | mother's husband [husband: former marriage] | आईचा माजी पती | माँ का पूर्व पति | mother's ex-husband | medium / medium / high | Not a stepfather: the mother's former husband. Descriptive. |
| 184 | `F.W` | father's wife | सावत्र आई | सौतेली माँ | stepmother | high / high / high |  |
| 185 | `M.H` | mother's husband | सावत्र वडील | सौतेले पिता | stepfather | high / high / high |  |
| 186 | `F.W~former.S` | father's wife's son [wife: former marriage] | वडिलांच्या माजी पत्नीचा मुलगा | पिता की पूर्व पत्नी का बेटा | father's ex-wife's son | medium / medium / high | Not a stepbrother: the son of the father's former wife by another partner. Descriptive. |
| 187 | `F.W~former.D` | father's wife's daughter [wife: former marriage] | वडिलांच्या माजी पत्नीची मुलगी | पिता की पूर्व पत्नी की बेटी | father's ex-wife's daughter | medium / medium / high | Not a stepsister: the daughter of the father's former wife by another partner. Descriptive. |
| 188 | `M.H~former.S` | mother's husband's son [husband: former marriage] | आईच्या माजी पतीचा मुलगा | माँ के पूर्व पति का बेटा | mother's ex-husband's son | medium / medium / high | Not a stepbrother: the son of the mother's former husband by another partner. Descriptive. |
| 189 | `M.H~former.D` | mother's husband's daughter [husband: former marriage] | आईच्या माजी पतीची मुलगी | माँ के पूर्व पति की बेटी | mother's ex-husband's daughter | medium / medium / high | Not a stepsister: the daughter of the mother's former husband by another partner. Descriptive. |
| 190 | `Par.Spo.S` | parent's spouse's son | सावत्र भाऊ | सौतेला भाई | stepbrother | high / high / high |  |
| 191 | `Par.Spo.D` | parent's spouse's daughter | सावत्र बहीण | सौतेली बहन | stepsister | high / high / high |  |
<!-- END GENERATED TABLE -->

## Step, half, adoptive and marriage-status terms: decisions

The engine now sees how each person on the path is linked, so these terms are pack choices. Please check each one.

- **Step-parents and step-children** (`F~step`, `M~step`, `P~step`, `S~step`, `D~step`, `C~step`): सावत्र (mr), सौतेला / सौतेली / सौतेले (hi), step- (en-IN). These are the same words a step-parent recorded only as the parent's spouse already had (`F.W`, `M.H`, `Spo.S`, `Spo.D`), so it does not matter whether a family records a step link or only the marriage. Relatives through a step-parent keep their usual words: a stepfather's brother is काका, a brother's stepson पुतण्या.
- **Step-siblings recorded through a step link** (`B~step`, `Z~step`, `Sb~step`): when a stepchild is linked to a step-parent by a `step` link, the step-parent's own children reach that child as a sibling through a step link. They get the stepbrother and stepsister words, सावत्र भाऊ / सावत्र बहीण (mr), सौतेला भाई / सौतेली बहन (hi), stepbrother / stepsister (en-IN), elder or younger alike: the same words as a step-sibling reached through the parents' marriage (`Par.Spo.S`). A **foster sibling** (`B~foster`, `Z~foster`, `Sb~foster`) is a foster brother / foster sister in Indian English, and keeps the family words in Marathi and Hindi, like foster parents. Adopted and dattak siblings are simply siblings (दादा, ताई).
- **Half-siblings** (`Sib~half`: rules `B~half`, `Z~half`, `Sb~half`): सावत्र भाऊ / सावत्र बहीण (mr), सौतेला भाई / सौतेली बहन (hi), half-brother / half-sister (en-IN), whether elder or younger: the half rules come before दादा, ताई, भैया and दीदी. Marathi and Hindi use the same words as for step-siblings, and many families simply say भाऊ or बहीण, so these are *medium*. A half-sibling's wife, husband and children keep the usual words (वहिनी, पुतण्या).
- **Adoptive and dattak parents** have no separate terms. A dattak son is his adoptive parents' son in law and in the family, and families call them बाबा / आई, पिताजी / माँ, father / mother; the adopted child is मुलगा / मुलगी, बेटा / बेटी, son / daughter. The path keeps the link kind, so the app can add "(दत्तक)" where a family wants it.
  - The **birth parents of an adopted or dattak child** also get the plain words. A rule sees one step at a time, and the link to a birth father is an ordinary birth link, so no rule can tell him apart from any other father. A family override cannot do it either, because both fathers have the path key `F`. The app should show the link kind next to the term when a person has parents of two kinds.
- **Foster links** (`~foster`): Indian English says foster father, foster mother, foster son and so on. Marathi and Hindi keep the family words (बाबा, आई, मुलगा), because children usually call foster parents that way; a reviewer may prefer a word such as पालक वडील or पालक पिता.
- **Former marriages** (`~former`: divorced, annulled, or a union recorded as ended):
  - An ex-spouse is माजी पती / माजी पत्नी (mr), पूर्व पति / पूर्व पत्नी (hi), ex-husband / ex-wife (en-IN), not पती / husband.
  - The ex-spouse's children by another partner are not stepchildren: `H~former.S` is माजी पतीचा मुलगा / पूर्व पति का बेटा / ex-husband's son (before this round they were सावत्र मुलगा, "stepson").
  - A parent's ex-spouse is not a step-parent (`F.W~former` वडिलांची माजी पत्नी, father's ex-wife), and that ex-spouse's children are not step-siblings (`F.W~former.S`).
  - A spouse's other spouse across a divorce is named as such: `H~former.W` माजी पतीची पत्नी (ex-husband's wife), `H.W~former` पतीची माजी पत्नी (husband's ex-wife). When both marriages ended, `H~former.W~former` gives माजी पतीची माजी पत्नी (ex-husband's ex-wife) and `W~former.H~former` माजी पत्नीचा माजी पती (ex-wife's ex-husband).
  - These longer labels are descriptions written out by hand (Marathi and Hindi have no single words), so their phrasing is *medium*.
  - In-laws through an ex-spouse keep their usual words (an ex-husband's father is सासरे, his brother दीर): many families keep using them. Reviewers may prefer माजी सासरे and the like.
  - A **separated** couple is still married: पती, and the spouse's children are stepchildren.
- **Marriages ended by death** (`H~widowed`, `W~widowed`) keep their words: a late husband is still पती / पति / husband, a late wife पत्नी / wife, and their relatives keep their terms. स्वर्गीय or कै. is an honorific the app can put before a deceased person's name; it is not part of the kinship term. The union status does not say which partner died, so the pack cannot add it safely either.
- **Co-wives** (`H~current.W~current`, viewer female): सवत / सौतन / co-wife, only when both of the husband's marriages are recorded as current (Hari's wives Godavari and Parvati in the test family). When one of the marriages ended in divorce the wives are named as above (माजी पतीची पत्नी, पतीची माजी पत्नी); when one ended by death, or a status was not recorded, the description "पतीची पत्नी" is shown.
  - **Data warning:** GEDCOM files from other programs and the legacy import record a marriage as current unless a divorce or annulment is stated. A widower who remarried would then have two current marriages, and his second wife would see the first as सवत. Record the first marriage as ended by death (widowed).

## Engagements: decisions

An engagement (साखरपुडा, सगाई) is recorded as a union of kind `engagement`. Before this round the engine treated every union as a marriage, so a fiancé was पती / husband, his mother सासू / mother-in-law, and a broken engagement recorded as ended read as माजी पती / ex-husband. Rules now see the kind of union (`~engaged`, `~married`), and the engagement rules come first in the pack. All of them are drafts; please check each one.

- **The fiancé(e)** (`H~engaged`, `W~engaged`, `Sp~engaged`):
  - Marathi: **होणारा नवरा / होणारी बायको** ("the husband / wife to be"), the words families use when they speak (माझा होणारा नवरा). We chose them over the formal **वाग्दत्त वर / वाग्दत्त वधू**, which are the written words (invitations, documents) and sound bookish as a label, and over **होणारा पती / होणारी पत्नी**, which would match the pack's पती / पत्नी. *Medium*: please say which a family would expect to see. A fiancé(e) whose sex is not recorded is होणारा जोडीदार (*low*).
  - Hindi: **मंगेतर** for both (*high*).
  - Indian English: **fiancé / fiancée**, and **fiancé(e)** when the sex is not recorded (*medium*).
  - An engagement whose status is not recorded, unknown, separated or ended by death is still an engagement: the same words.
- **A broken engagement** (`Spo~engaged~former`: an engagement recorded as ended or annulled) is not a former marriage. It is a describe rule, so the app shows the description, built from the pack's ex-fiancé words: **माजी होणारा नवरा / माजी होणारी बायको** (mr, *low*: a reviewer may prefer a phrase such as "ज्याच्याशी साखरपुडा मोडला"), **पूर्व मंगेतर** (hi, *medium*), **ex-fiancé / ex-fiancée** (en-IN). Never माजी पती or ex-husband.
- **No in-law or step terms through an engagement.** A fiancé(e)'s relatives, and a relative's fiancé(e), are described, not given the marriage words, by the describe rules `Spo~engaged.*`, `*.Spo~engaged`, `Spo~engaged.*.*`, `*.Spo~engaged.*`, `*.*.Spo~engaged` and `*.*.*.Spo~engaged` (an engagement at every position where a pack rule has a spouse step; the longest rules have four steps):

  | Path | Without these rules | Now (mr / hi / en-IN) |
  |---|---|---|
  | fiancé's mother (`H.M`) | सासू / सास / mother-in-law | होणाऱ्या नवऱ्याची आई / मंगेतर की माँ / fiancé's mother |
  | fiancé's elder brother (`H.eB`, woman) | दीर / जेठ / brother-in-law | होणाऱ्या नवऱ्याचा मोठा भाऊ / मंगेतर का बड़ा भाई / fiancé's elder brother |
  | son's fiancée (`S.W`) | सून / बहू / daughter-in-law | मुलाची होणारी बायको / बेटे की मंगेतर / son's fiancée |
  | daughter's fiancé (`D.H`) | जावई / दामाद / son-in-law | मुलीचा होणारा नवरा / बेटी का मंगेतर / daughter's fiancé |
  | younger brother's fiancée (`yB.W`) | भावजय / बहू / sister-in-law | धाकट्या भावाची होणारी बायको / छोटे भाई की मंगेतर / younger brother's fiancée |
  | daughter's fiancé's father (`D.H.F`) | व्याही / समधी / child's father-in-law | मुलीच्या होणाऱ्या नवऱ्याचे वडील / बेटी के मंगेतर का पिता / daughter's fiancé's father |
  | husband's ex-fiancée (`H.W`, broken) | पतीची माजी पत्नी / husband's ex-wife | पतीची माजी होणारी बायको / पति की पूर्व मंगेतर / husband's ex-fiancée |

  *Medium* for Marathi and Hindi: many families start using the in-law words at the engagement (आई or सासूबाई for the fiancé's mother, होणारी वहिनी or भाभी for a brother's fiancée). A family that does can set an override, but overrides are keyed by the path, so an override for `H.M` also names a husband's mother (the same word in practice).
- **Engaged, then married.** When a couple has both an engagement and a marriage recorded, the marriage names them (पती / husband), even if the engagement was never closed. A divorced couple who are engaged again are engaged (होणारा नवरा). A couple whose engagement and marriage both ended are named by the marriage (माजी पती).
- **Descriptions use the engagement words.** The pack's fallback words have entries for an engaged step, written like the pattern for that step:

  ```json
  "H~engaged": { "word": "होणारा नवरा", "oblique": "होणाऱ्या नवऱ्या" },
  "H~engaged~former": { "word": "माजी होणारा नवरा", "oblique": "माजी होणाऱ्या नवऱ्या" }
  ```

  Oblique forms: होणारा नवरा → होणाऱ्या नवऱ्या, होणारी बायको → होणाऱ्या बायको, होणारा जोडीदार → होणाऱ्या जोडीदारा. Hindi मंगेतर does not change; its possessive agrees with the person (बहन का मंगेतर, भाई की मंगेतर). A pack without these words describes an engagement with its spouse word.
- Kinds of union other than an engagement keep every marriage term: a **partnership**, and a union whose kind is **unknown** (as some imported files record it), are named like a marriage.

## Descriptions when no rule applies

The engine composes a description from step words, applied left to right. Hindi and Marathi possessives agree with the possessed word, so the pack gives gendered templates and oblique word forms:

| Variant | Possessed word: masculine / feminine / neuter | When the phrase owns another possessive | Example (`W.eZ.H.S`) |
|---|---|---|---|
| en-IN | `{owner}'s {thing}` | (same) | wife's elder sister's husband's son |
| hi | `{owner} का` / `की` / `के {thing}` | `के` / `की` / `के`, and the word's oblique form | पत्नी की बड़ी बहन के पति का बेटा |
| mr | `{owner}चा` / `ची` / `चे {thing}`, joined to the owner's oblique form | `च्या` | पत्नीच्या मोठ्या बहिणीच्या पतीचा मुलगा |

The template is chosen by the possessed word's agreement class: the word's own `"gender"` where the pack gives one, else the sex of the step (F S B H masculine, M D Z W feminine, P C Sb Sp neuter). The pack sets it where the word's grammar differs from the step:

- Marathi वडील takes the plural, honorific agreement: `{ "word": "वडील", "oblique": "वडिलां", "gender": "n" }`, so आईचे वडील and आईच्या वडिलांचा भाऊ.
- Hindi संतान (a child of unknown sex) is feminine, `"gender": "f"`: पिता की संतान, संतान की संतान.
- Hindi जीवनसाथी and Marathi जोडीदार (a spouse of unknown sex) are masculine, `"gender": "m"`: पिता का जीवनसाथी, वडिलांचा जोडीदार.

Oblique forms: Marathi वडील → वडिलां, भाऊ → भावा, बहीण → बहिणी, मुलगा → मुला, मुलगी → मुली, मोठा भाऊ → मोठ्या भावा, धाकटी बहीण → धाकट्या बहिणी; Hindi बेटा → बेटे, बड़ा भाई → बड़े भाई, छोटा भाई → छोटे भाई.

| Path | Marathi | Hindi |
|---|---|---|
| father's sister's son | वडिलांच्या बहिणीचा मुलगा | पिता की बहन का बेटा |
| mother's brother's wife | आईच्या भावाची पत्नी | माँ के भाई की पत्नी |
| husband's elder brother's daughter | पतीच्या मोठ्या भावाची मुलगी | पति के बड़े भाई की बेटी |
| daughter's son's son | मुलीच्या मुलाचा मुलगा | बेटी के बेटे का बेटा |
| brother's wife's father | भावाच्या पत्नीचे वडील | भाई की पत्नी का पिता |
| brother's child's son | भावाच्या अपत्याचा मुलगा | भाई की संतान का बेटा |

What is left (please review):

- **Respectful agreement.** Husbands and brothers get singular agreement in both languages: बहिणीचा पती rather than the more respectful बहिणीचे पती, and पत्नी का पिता rather than पत्नी के पिता. A reviewer can change this per word with `"gender"`.
- **Neutral words.** Marathi पालक and भावंड and Hindi माता/पिता and भाई/बहन take the neuter or plural form (आईचे पालक, पिता के भाई/बहन).
- **Descriptions see engagements, but not other qualifiers.** A path through an engagement is described with the fiancé(e) words (see the engagement decisions). A path through an ex-husband that no rule covers is still described with पती (husband); rules cover the common cases: the ex-spouse, the ex-spouse's children, and a parent's ex-spouse and that ex-spouse's children.

The word for yourself is *you* / आप / तुम्ही.

## Family overrides

- A family (or one user) can replace the term for a path in one language. Path keys never carry qualifiers, so an override for `F` applies to a father of any link kind, an override for `eB` to an elder half-brother as well, and an override for `H` or `H.M` to a fiancé and his mother as well as to a husband and his.
- **Age-generalized overrides:** an override written without an age mark also covers the elder and younger forms. One override for `F.Z` (father's sister) names both `F.eZ` and `F.yZ`, so "in our family Atya is called Akka" needs one override, not two.
  - An exact override still wins: `F.yZ` beats `F.Z` for a younger sister.
  - User overrides beat family ones, and among age-generalized overrides the one that generalizes fewer steps wins.
  - Write the key without the age mark: `F.uZ` is not a path key and matches nothing.

## What the engine cannot express yet

These affect which term is shown. They are engine limitations, not pack choices.

- **Birth parents of an adopted child** cannot be told apart from other parents (see the decisions above).
- **Who died, and when.** A union ended by death does not say which partner died or when, so a father's late first wife (`F.W~widowed`) is still सावत्र आई, even if she died before you were born.
- **Cousins' age relative to you** is not available (only siblings carry elder/younger), so cousin terms ignore it.
- **Viewer-sex conditions:** Hindi and Marathi in-law terms that assume a husband (`H.…`) apply only to a female viewer, and those that assume a wife (`W.…`) only to a male viewer; so do Indian English *co-brother* (a man's) and *co-sister* (a woman's). Marathi पुतण्या / पुतणी (a man's brother's children) and भाचा / भाची (a woman's) also depend on the viewer. If the viewer's sex is not recorded, the Indian English term or the description is shown. Labels that name the spouse outright (ex-husband's son) need no condition.

## Names

- **Marathi (`mr`):** *Given + middle + Surname*, where the middle name is computed from the tree, never typed twice:
  - an unmarried woman: her father's given name (अनिता सुरेश जोशी);
  - a married woman: the given name of the husband of her latest marriage (`from: "latest-husband"`, counting current marriages and marriages ended by death), with her married record (माधुरी संजय जोशी). A **widow keeps her late husband's name** (गंगूबाई गोविंद जोशी), and a widow who remarried takes her new husband's (पल्लवी कुणाल देशमुख). Her birth record keeps the maiden pattern (माधुरी श्रीकांत देशमुख). The father's-name rule counts the same statuses, so a widow never shows both names;
  - a divorced woman: her father's name again (माधुरी श्रीकांत जोशी). A separated woman is treated the same way. **Please confirm** (see the open questions);
  - a man: his father's given name, married or not (संजय सुरेश जोशी). The plan said "father's name when unmarried"; applied to men that would drop the father's name at marriage, which is not Marathi practice, so men have their own rule. **Please confirm.**
  - The father is found through `linkKinds: ["dattak", "adoptive", "birth"]`: a **dattak or adopted child takes the adoptive father's given name** (आदित्य महेश जोशी), even when the birth father is also recorded. A step or foster father never gives his name: Ishaan keeps his late father's (ईशान सचिन गोखले).
- **Hindi and Indian English:** *Honorific + Given + Middle + Surname* from the stored parts, short form *Given*, married name preferred over birth name. Names are kept in Devanagari and Latin; the app should ask for Latin script when showing names in Indian English.

## Fields, privacy and reminders

Decisions for the family and for legal review:

| Field | Labels (en / mr / hi) | Rules | To review |
|---|---|---|---|
| `gotra` | Gotra / गोत्र / गोत्र | special category, father's line, a woman keeps her birth gotra, not offered in the EEA, UK or Saudi Arabia | Is "keeps her birth gotra" the right default? |
| `kuldevi` | Kuldevi / कुलदेवी / कुलदेवी | special category, father's line, a married woman follows her husband's family | Religious data: should it also be disabled in the EEA/UK like gotra? |
| `kuldevata` | Kuldevata / कुलदैवत / कुलदेवता | as kuldevi | Marathi label कुलदैवत vs कुलदेवता |
| `native-place` | Native place (gaon) / मूळ गाव / पैतृक गाँव | normal, father's line, kept after marriage | Hindi label पैतृक गाँव (ancestral village) |

- **No caste or community field** is shipped (special-category data and a social risk); families can use private notes.
- **Privacy defaults:** living adults' contact details visible to admins, special-category fields to the person themself; minors show names and relationships to members, everything else to admins (special fields to the person or guardian).
- **Ties:** sworn siblings (rakhi / मानलेला भाऊ), guardian, godparent and other. Ties never change kinship terms.
- **Reminders** (labels to review): वाढदिवस / जन्मदिन (birthday, on), तिथीनुसार वाढदिवस / तिथि के अनुसार जन्मदिन (birthday by tithi, sunrise, off), श्राद्ध (shraddha by tithi, afternoon rule, on, 7 and 1 days before), पुण्यतिथी / पुण्यतिथि (Gregorian death anniversary, off), लग्नाचा वाढदिवस / शादी की सालगिरह (wedding anniversary, on), पितृपक्ष प्रारंभ / पितृ पक्ष आरंभ (on, 7 and 1 days before), सर्वपित्री अमावस्या / सर्व पितृ अमावस्या (on, 3 days before and on the day).

## Open questions for reviewers

1. Marathi: father's sister's husband is काका (the first family's word; a state-wide dialect survey reports काका and मामा). Do other families want मामा or आतोबा? Mother's sister's husband — काका, मावसा or मावसोबा?
2. Marathi: a woman's sister's husband — भाऊजी, दाजी or जिजाजी? A man's sister's husband — मेहुणा?
3. Marathi: husband's elder brother — दीर, मोठे दीर or भाऊजी?
4. Marathi, answered: a woman's brother's son is her भाचा and a man's is his पुतण्या (the Survey of Dialects of Marathi and the Maharashtra Shabdakosh agree).
5. Hindi: an elder brother's term for his younger brother's wife — बहू, भयहू, भावज, or her name?
6. Hindi: father's mother's parents and mother's mother's parents — परदादा/परदादी or परनाना/परनानी?
7. Indian English: are the bracketed qualifiers ("uncle (father's elder brother)") helpful, or should labels be just "uncle" / "aunt"?
8. Descriptions: are the gendered Marathi and Hindi descriptions natural? Marathi now uses वडील with the honorific चे for a possessed father (भावाच्या पत्नीचे वडील, आईचे वडील); should husbands and brothers also get the respectful form (बहिणीचे पती)?
9. Half-siblings: सावत्र भाऊ / सावत्र बहीण and सौतेला भाई / सौतेली बहन, or the plain sibling words (भाऊ, भाई)?
10. Ex-spouses: माजी पती / माजी पत्नी (mr) and पूर्व पति / पूर्व पत्नी (hi)? Should in-laws through an ex-spouse keep their words (सासरे, दीर) or become माजी सासरे and so on?
11. Co-wives: are सवत / सौतन acceptable labels, or would families rather see the description?
12. Foster parents: is there a Marathi or Hindi word families would use (पालक वडील, पालक पिता), or do they keep बाबा / पिताजी?
13. Names: should a divorced or separated woman keep her husband's name instead of going back to her father's?
14. Engagements, Marathi: होणारा नवरा / होणारी बायको, वाग्दत्त वर / वाग्दत्त वधू, or होणारा पती / होणारी पत्नी? And for a broken engagement, माजी होणारा नवरा or a phrase?
15. Engagements: should the fiancé(e)'s family get descriptions (होणाऱ्या नवऱ्याची आई, मंगेतर की माँ) or the in-law words families often start using at the engagement (सासूबाई, होणारी वहिनी, भाभी)?
16. Engagements, Indian English: is "fiancé(e)" acceptable when the sex is not recorded, or should the label be "fiancé" or "betrothed"?
17. Marathi: a great-great-grandfather is निपणजोबा here. Do families say खापरपणजोबा for the same generation, or for the one above it?
