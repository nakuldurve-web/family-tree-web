# India pack: terms for family review

> **Status: draft. Every Marathi, Hindi and Indian English term in this pack needs native-speaker review before launch.**
> The terms were compiled from general knowledge, not from a reviewed source. Rows marked *medium* or *low* are the ones we are least sure about, but *high* rows still need a check: usage varies by region and by family, and families can override any term for themselves.

Pack: `india` 1.0.0 · variants `mr` (Marathi, default), `hi` (Hindi), `en-IN` (Indian English) · source of truth: [`src/pack.json`](src/pack.json)

## How to review

- Each row is one kinship rule. The **Path** is the relationship from you (the viewer) to the person, read left to right: `F.eB.W` is "father's elder brother's wife".
- A term followed by *(via #N `X`)* comes from a later, more general rule (row N, path `X`). For example, Marathi uses काका for both the father's elder and younger brother, so `F.eB` falls through to `F.B`.
- A dash followed by *italic text* means no rule gives that language a term; the app shows the composed description instead.
- **Confidence** is per language (mr / hi / en-IN): *high*, *medium* or *low*.
- Some rules apply only when the viewer is male or female (for example, Hindi साला is a man's wife's brother). These show the condition next to the path.

To correct a term, edit `src/pack.json` and regenerate the table:

```sh
UPDATE_REVIEW=1 pnpm --filter @ft/pack-india test
```

Confidence lives in each rule's `note`, in the form `needs native-speaker review (mr: low; hi: medium): reason`. Languages not listed in the parentheses are *high*. Remove the note (or the language from it) once a reviewer has confirmed the term.

### Path notation

| Code | Meaning | Code | Meaning |
|---|---|---|---|
| `F` / `M` / `P` | father / mother / parent (sex not recorded) | `B` / `Z` / `Sb` | brother / sister / sibling |
| `S` / `D` / `C` | son / daughter / child | `eB`, `yZ`, … | elder brother, younger sister, … (relative to the person before) |
| `H` / `W` / `Sp` | husband / wife / spouse | `Par`, `Ch`, `Sib`, `Spo` | any parent, child, sibling, spouse |

A sibling without `e`/`y` matches any age. Elder/younger comes from birth dates, else from the recorded birth order.

## Kinship terms

<!-- BEGIN GENERATED TABLE -->
| # | Path | Meaning | Marathi (mr) | Hindi (hi) | Indian English (en-IN) | Confidence (mr / hi / en-IN) | Notes |
|---|---|---|---|---|---|---|---|
| 1 | `F` | father | बाबा | पिताजी | father | high / high / high | Address words vary by family (mr: वडील is the formal word, also पप्पा, अण्णा; hi: पापा, बाबूजी); families can override. |
| 2 | `M` | mother | आई | माँ | mother | high / high / high |  |
| 3 | `F.F` | father's father | आजोबा (via #7 `Par.F`) | दादा | paternal grandfather | high / high / high |  |
| 4 | `F.M` | father's mother | आजी (via #8 `Par.M`) | दादी | paternal grandmother | high / high / high |  |
| 5 | `M.F` | mother's father | आजोबा (via #7 `Par.F`) | नाना | maternal grandfather | high / high / high |  |
| 6 | `M.M` | mother's mother | आजी (via #8 `Par.M`) | नानी | maternal grandmother | high / high / high |  |
| 7 | `Par.F` | parent's father | आजोबा | — *माता/पिता के पिता* | grandfather | high / — / high |  |
| 8 | `Par.M` | parent's mother | आजी | — *माता/पिता के माँ* | grandmother | high / — / high |  |
| 9 | `F.F.F` | father's father's father | पणजोबा (via #17 `Par.Par.F`) | परदादा | paternal great-grandfather | high / high / high |  |
| 10 | `F.F.M` | father's father's mother | पणजी (via #18 `Par.Par.M`) | परदादी | paternal great-grandmother | high / high / high |  |
| 11 | `F.M.F` | father's mother's father | पणजोबा (via #17 `Par.Par.F`) | परदादा | paternal great-grandfather | high / medium / high | needs native-speaker review (hi: medium): the father's mother's father; some families say परनाना (the father's नाना). |
| 12 | `F.M.M` | father's mother's mother | पणजी (via #18 `Par.Par.M`) | परदादी | paternal great-grandmother | high / medium / high | needs native-speaker review (hi: medium): the father's mother's mother; some families say परनानी (the father's नानी). |
| 13 | `M.F.F` | mother's father's father | पणजोबा (via #17 `Par.Par.F`) | परनाना | maternal great-grandfather | high / high / high |  |
| 14 | `M.F.M` | mother's father's mother | पणजी (via #18 `Par.Par.M`) | परनानी | maternal great-grandmother | high / high / high |  |
| 15 | `M.M.F` | mother's mother's father | पणजोबा (via #17 `Par.Par.F`) | परनाना | maternal great-grandfather | high / medium / high | needs native-speaker review (hi: medium): the mother's mother's father. |
| 16 | `M.M.M` | mother's mother's mother | पणजी (via #18 `Par.Par.M`) | परनानी | maternal great-grandmother | high / medium / high | needs native-speaker review (hi: medium): the mother's mother's mother. |
| 17 | `Par.Par.F` | parent's parent's father | पणजोबा | — *माता/पिता के माता/पिता के पिता* | great-grandfather | high / — / high |  |
| 18 | `Par.Par.M` | parent's parent's mother | पणजी | — *माता/पिता के माता/पिता के माँ* | great-grandmother | high / — / high |  |
| 19 | `F.F.B` | father's father's brother | आजोबा | दादा | grand-uncle (grandfather's brother) | medium / medium / medium | needs native-speaker review (hi: medium; mr: medium; en-IN: medium): a grandfather's brother is usually called by the grandfather word, often qualified (बड़े/छोटे दादा, मोठे/धाकटे आजोबा). |
| 20 | `F.F.B.W` | father's father's brother's wife | आजी | दादी | grand-aunt (grandfather's brother's wife) | medium / medium / medium | needs native-speaker review (hi: medium; mr: medium; en-IN: medium): usually called by the grandmother word, often qualified. |
| 21 | `M.F.B` | mother's father's brother | आजोबा | नाना | grand-uncle (grandfather's brother) | medium / medium / medium | needs native-speaker review (hi: medium; mr: medium; en-IN: medium): a maternal grandfather's brother is usually called by the grandfather word. |
| 22 | `M.F.B.W` | mother's father's brother's wife | आजी | नानी | grand-aunt (grandfather's brother's wife) | medium / medium / medium | needs native-speaker review (hi: medium; mr: medium; en-IN: medium): usually called by the grandmother word. |
| 23 | `F.eB` | father's elder brother | काका (via #25 `F.B`) | ताऊ | uncle (father's elder brother) | high / high / high |  |
| 24 | `F.yB` | father's younger brother | काका (via #25 `F.B`) | चाचा | uncle (father's younger brother) | high / high / high |  |
| 25 | `F.B` | father's brother | काका | ताऊ/चाचा | uncle (father's brother) | high / high / high | Used when the uncle's age relative to the father is unknown: hi shows both words until birth order is entered. mr uses काका for all of the father's brothers (families may qualify: मोठे काका, धाकटे काका). |
| 26 | `F.eB.W` | father's elder brother's wife | काकू (via #28 `F.B.W`) | ताई | aunt (father's elder brother's wife) | high / high / high |  |
| 27 | `F.yB.W` | father's younger brother's wife | काकू (via #28 `F.B.W`) | चाची | aunt (father's younger brother's wife) | high / high / high |  |
| 28 | `F.B.W` | father's brother's wife | काकू | ताई/चाची | aunt (father's brother's wife) | high / high / high | Used when the uncle's age relative to the father is unknown: hi shows both words until birth order is entered. mr uses काकू for the wife of any of the father's brothers. |
| 29 | `F.Z` | father's sister | आत्या | बुआ | aunt (father's sister) | high / high / high |  |
| 30 | `F.Z.H` | father's sister's husband | मामा | फूफा | uncle (father's sister's husband) | low / high / high | needs native-speaker review (mr: low): many Marathi families call the father's sister's husband मामा; आतोबा is also used. |
| 31 | `M.B` | mother's brother | मामा | मामा | uncle (mother's brother) | high / high / high |  |
| 32 | `M.B.W` | mother's brother's wife | मामी | मामी | aunt (mother's brother's wife) | high / high / high |  |
| 33 | `M.Z` | mother's sister | मावशी | मौसी | aunt (mother's sister) | high / high / high |  |
| 34 | `M.Z.H` | mother's sister's husband | काका | मौसा | uncle (mother's sister's husband) | low / high / high | needs native-speaker review (mr: low): काका is a common address for the mother's sister's husband; मावसा and मावसोबा are also used. |
| 35 | `eB` | elder brother | दादा | भैया | elder brother | high / high / high |  |
| 36 | `yB` | younger brother | धाकटा भाऊ | छोटा भाई | younger brother | high / high / high |  |
| 37 | `B` | brother | भाऊ | भाई | brother | high / high / high |  |
| 38 | `eZ` | elder sister | ताई | दीदी | elder sister | high / high / high |  |
| 39 | `yZ` | younger sister | धाकटी बहीण | छोटी बहन | younger sister | high / high / high |  |
| 40 | `Z` | sister | बहीण | बहन | sister | high / high / high |  |
| 41 | `Sb` | sibling | भावंड | — *भाई/बहन* | sibling | high / — / high |  |
| 42 | `eB.W` | elder brother's wife | वहिनी | भाभी | sister-in-law (brother's wife) (via #44 `B.W`) | high / high / high |  |
| 43 | `yB.W` (viewer male) | younger brother's wife | भावजय (via #44 `B.W`) | बहू | sister-in-law (brother's wife) (via #44 `B.W`) | medium / low / high | needs native-speaker review (hi: low): an elder brother traditionally treats his younger brother's wife as a बहू; regional words include भयहू and भावज, and many families use her name. |
| 44 | `B.W` | brother's wife | भावजय | भाभी | sister-in-law (brother's wife) | medium / medium / high | needs native-speaker review (hi: medium; mr: medium): भाभी is certain for an elder brother's wife and usual from sisters for any brother's wife; भावजय is the general Marathi word, वहिनी the usual address. |
| 45 | `eZ.H` | elder sister's husband | — *मोठी बहीण यांचे पती* | जीजा | brother-in-law (sister's husband) (via #49 `Z.H`) | — / high / high |  |
| 46 | `yZ.H` | younger sister's husband | — *धाकटी बहीण यांचे पती* | बहनोई | brother-in-law (sister's husband) (via #49 `Z.H`) | — / medium / high | needs native-speaker review (hi: medium): जीजा is mainly for an elder sister's husband; बहनोई is the general word. |
| 47 | `Z.H` (viewer male) | sister's husband | मेहुणा | जीजा (via #49 `Z.H`) | brother-in-law (sister's husband) (via #49 `Z.H`) | medium / medium / high | needs native-speaker review (mr: medium): मेहुणा is reciprocal between a man and his wife's brother; दाजी is a common address in some regions. |
| 48 | `Z.H` (viewer female) | sister's husband | भाऊजी | जीजा (via #49 `Z.H`) | brother-in-law (sister's husband) (via #49 `Z.H`) | low / medium / high | needs native-speaker review (mr: low): a woman's sister's husband; दाजी and जिजाजी are also used. |
| 49 | `Z.H` | sister's husband | — *बहीण यांचे पती* | जीजा | brother-in-law (sister's husband) | — / medium / high | needs native-speaker review (hi: medium): used when the sister's age is unknown. |
| 50 | `H` | husband | पती | पति | husband | high / high / high |  |
| 51 | `W` | wife | पत्नी | पत्नी | wife | high / high / high |  |
| 52 | `Sp` | spouse | जोडीदार | जीवनसाथी | spouse | medium / medium / high | needs native-speaker review (hi: medium; mr: medium): neutral words for a spouse whose sex is not recorded. |
| 53 | `Spo.F` | spouse's father | सासरे | ससुर | father-in-law | high / high / high |  |
| 54 | `Spo.M` | spouse's mother | सासू | सास | mother-in-law | high / high / high |  |
| 55 | `W.B` (viewer male) | wife's brother | मेहुणा | साला | brother-in-law (via #61 `Spo.B`) | high / high / high | साला is the kinship word but is also a common insult; many families say साले साहब or use the name. |
| 56 | `W.Z` (viewer male) | wife's sister | मेव्हणी | साली | sister-in-law (via #62 `Spo.Z`) | high / high / high | मेहुणी is an equally common Marathi spelling. |
| 57 | `H.eB` (viewer female) | husband's elder brother | दीर (via #59 `H.B`) | जेठ | brother-in-law (via #61 `Spo.B`) | medium / high / high |  |
| 58 | `H.yB` (viewer female) | husband's younger brother | दीर | देवर | brother-in-law (via #61 `Spo.B`) | high / high / high |  |
| 59 | `H.B` (viewer female) | husband's brother | दीर | जेठ/देवर | brother-in-law (via #61 `Spo.B`) | medium / high / high | needs native-speaker review (mr: medium): दीर is certain for the husband's younger brother; for an elder brother families also say मोठे दीर or भाऊजी. hi shows both words until birth order is entered. |
| 60 | `H.Z` (viewer female) | husband's sister | नणंद | ननद | sister-in-law (via #62 `Spo.Z`) | high / high / high |  |
| 61 | `Spo.B` | spouse's brother | — *जोडीदार यांचे भाऊ* | — *जीवनसाथी के भाई* | brother-in-law | — / — / high |  |
| 62 | `Spo.Z` | spouse's sister | — *जोडीदार यांचे बहीण* | — *जीवनसाथी के बहन* | sister-in-law | — / — / high |  |
| 63 | `W.Z.H` (viewer male) | wife's sister's husband | साडू | साढ़ू | co-brother (via #69 `W.Z.H`) | high / high / high |  |
| 64 | `W.B.W` (viewer male) | wife's brother's wife | — *पत्नी यांचे भाऊ यांचे पत्नी* | सलहज | sister-in-law (via #71 `Spo.B.W`) | — / medium / high | needs native-speaker review (hi: medium): the wife's brother's wife. |
| 65 | `H.eB.W` (viewer female) | husband's elder brother's wife | जाऊ (via #67 `H.B.W`) | जेठानी | co-sister (via #70 `H.B.W`) | high / high / high |  |
| 66 | `H.yB.W` (viewer female) | husband's younger brother's wife | जाऊ (via #67 `H.B.W`) | देवरानी | co-sister (via #70 `H.B.W`) | high / high / high |  |
| 67 | `H.B.W` (viewer female) | husband's brother's wife | जाऊ | जेठानी/देवरानी | co-sister (via #70 `H.B.W`) | high / high / high | mr uses जाऊ for the wife of an elder or younger brother of the husband; hi shows both words until birth order is entered. |
| 68 | `H.Z.H` (viewer female) | husband's sister's husband | — *पती यांचे बहीण यांचे पती* | ननदोई | brother-in-law (via #72 `Spo.Z.H`) | — / medium / high | needs native-speaker review (hi: medium): the husband's sister's husband. |
| 69 | `W.Z.H` (viewer male) | wife's sister's husband | साडू (via #63 `W.Z.H`) | साढ़ू (via #63 `W.Z.H`) | co-brother | high / high / high |  |
| 70 | `H.B.W` (viewer female) | husband's brother's wife | जाऊ (via #67 `H.B.W`) | जेठानी/देवरानी (via #67 `H.B.W`) | co-sister | high / high / high |  |
| 71 | `Spo.B.W` | spouse's brother's wife | — *जोडीदार यांचे भाऊ यांचे पत्नी* | — *जीवनसाथी के भाई के पत्नी* | sister-in-law | — / — / high |  |
| 72 | `Spo.Z.H` | spouse's sister's husband | — *जोडीदार यांचे बहीण यांचे पती* | — *जीवनसाथी के बहन के पति* | brother-in-law | — / — / high |  |
| 73 | `S` | son | मुलगा | बेटा | son | high / high / high |  |
| 74 | `D` | daughter | मुलगी | बेटी | daughter | high / high / high |  |
| 75 | `C` | child | अपत्य | संतान | child | high / high / high |  |
| 76 | `S.W` | son's wife | सून | बहू | daughter-in-law | high / high / high |  |
| 77 | `D.H` | daughter's husband | जावई | दामाद | son-in-law | high / high / high |  |
| 78 | `Ch.Spo.F` | child's spouse's father | व्याही | समधी | child's father-in-law | high / high / medium | needs native-speaker review (en-IN: medium): Indian English often borrows samdhi / vyahi. |
| 79 | `Ch.Spo.M` | child's spouse's mother | व्याहीण | समधन | child's mother-in-law | high / high / medium | needs native-speaker review (en-IN: medium): Indian English often borrows samdhan / vyahin. |
| 80 | `Spo.S` | spouse's son | सावत्र मुलगा | सौतेला बेटा | stepson | high / high / high |  |
| 81 | `Spo.D` | spouse's daughter | सावत्र मुलगी | सौतेली बेटी | stepdaughter | high / high / high |  |
| 82 | `S.S` | son's son | नातू (via #86 `Ch.S`) | पोता | grandson (via #86 `Ch.S`) | high / high / high |  |
| 83 | `S.D` | son's daughter | नात (via #87 `Ch.D`) | पोती | granddaughter (via #87 `Ch.D`) | high / high / high |  |
| 84 | `D.S` | daughter's son | नातू (via #86 `Ch.S`) | नाती | grandson (via #86 `Ch.S`) | high / high / high |  |
| 85 | `D.D` | daughter's daughter | नात (via #87 `Ch.D`) | नातिन | granddaughter (via #87 `Ch.D`) | high / high / high |  |
| 86 | `Ch.S` | child's son | नातू | — *संतान के बेटे* | grandson | high / — / high |  |
| 87 | `Ch.D` | child's daughter | नात | — *संतान के बेटी* | granddaughter | high / — / high |  |
| 88 | `Ch.C` | child's child | नातवंड | — *संतान के संतान* | grandchild | high / — / high |  |
| 89 | `S.S.S` | son's son's son | पणतू (via #91 `Ch.Ch.S`) | परपोता | great-grandson (via #91 `Ch.Ch.S`) | high / high / high |  |
| 90 | `S.S.D` | son's son's daughter | पणती (via #92 `Ch.Ch.D`) | परपोती | great-granddaughter (via #92 `Ch.Ch.D`) | high / high / high |  |
| 91 | `Ch.Ch.S` | child's child's son | पणतू | — *संतान के संतान के बेटे* | great-grandson | high / — / high |  |
| 92 | `Ch.Ch.D` | child's child's daughter | पणती | — *संतान के संतान के बेटी* | great-granddaughter | high / — / high |  |
| 93 | `B.S` (viewer female) | brother's son | भाचा | भतीजा (via #97 `B.S`) | nephew (brother's son) (via #97 `B.S`) | medium / high / high | needs native-speaker review (mr: medium): in Marathi a woman's brother's son is her भाचा (आत्या and भाचा); a man's is his पुतण्या (काका and पुतण्या). |
| 94 | `B.D` (viewer female) | brother's daughter | भाची | भतीजी (via #98 `B.D`) | niece (brother's daughter) (via #98 `B.D`) | medium / high / high | needs native-speaker review (mr: medium): in Marathi a woman's brother's daughter is her भाची; a man's is his पुतणी. |
| 95 | `B.S` (viewer male) | brother's son | पुतण्या | भतीजा (via #97 `B.S`) | nephew (brother's son) (via #97 `B.S`) | high / high / high |  |
| 96 | `B.D` (viewer male) | brother's daughter | पुतणी | भतीजी (via #98 `B.D`) | niece (brother's daughter) (via #98 `B.D`) | high / high / high |  |
| 97 | `B.S` | brother's son | — *भाऊ यांचे मुलगा* | भतीजा | nephew (brother's son) | — / high / high |  |
| 98 | `B.D` | brother's daughter | — *भाऊ यांचे मुलगी* | भतीजी | niece (brother's daughter) | — / high / high |  |
| 99 | `Z.S` | sister's son | भाचा | भांजा | nephew (sister's son) | high / high / high |  |
| 100 | `Z.D` | sister's daughter | भाची | भांजी | niece (sister's daughter) | high / high / high |  |
| 101 | `H.B.S` (viewer female) | husband's brother's son | पुतण्या | भतीजा | nephew (via #109 `Spo.Sib.S`) | high / high / high |  |
| 102 | `H.B.D` (viewer female) | husband's brother's daughter | पुतणी | भतीजी | niece (via #110 `Spo.Sib.D`) | high / high / high |  |
| 103 | `H.Z.S` (viewer female) | husband's sister's son | भाचा | भांजा | nephew (via #109 `Spo.Sib.S`) | high / high / high |  |
| 104 | `H.Z.D` (viewer female) | husband's sister's daughter | भाची | भांजी | niece (via #110 `Spo.Sib.D`) | high / high / high |  |
| 105 | `W.Z.S` (viewer male) | wife's sister's son | भाचा | भांजा | nephew (via #109 `Spo.Sib.S`) | low / medium / high | needs native-speaker review (hi: medium; mr: low): a husband usually uses his wife's word for her sister's son. |
| 106 | `W.Z.D` (viewer male) | wife's sister's daughter | भाची | भांजी | niece (via #110 `Spo.Sib.D`) | low / medium / high | needs native-speaker review (hi: medium; mr: low): a husband usually uses his wife's word for her sister's daughter. |
| 107 | `W.B.S` (viewer male) | wife's brother's son | भाचा | भतीजा | nephew (via #109 `Spo.Sib.S`) | low / medium / high | needs native-speaker review (hi: medium; mr: low): a husband usually uses his wife's word for her brother's son. |
| 108 | `W.B.D` (viewer male) | wife's brother's daughter | भाची | भतीजी | niece (via #110 `Spo.Sib.D`) | low / medium / high | needs native-speaker review (hi: medium; mr: low): a husband usually uses his wife's word for her brother's daughter. |
| 109 | `Spo.Sib.S` | spouse's sibling's son | — *जोडीदार यांचे भावंड यांचे मुलगा* | — *जीवनसाथी के भाई/बहन के बेटे* | nephew | — / — / high |  |
| 110 | `Spo.Sib.D` | spouse's sibling's daughter | — *जोडीदार यांचे भावंड यांचे मुलगी* | — *जीवनसाथी के भाई/बहन के बेटी* | niece | — / — / high |  |
| 111 | `Sib.S` | sibling's son | — *भावंड यांचे मुलगा* | — *भाई/बहन के बेटे* | nephew | — / — / high |  |
| 112 | `Sib.D` | sibling's daughter | — *भावंड यांचे मुलगी* | — *भाई/बहन के बेटी* | niece | — / — / high |  |
| 113 | `F.B.S` | father's brother's son | चुलत भाऊ | चचेरा भाई | cousin brother (via #121 `Par.Sib.S`) | high / high / high |  |
| 114 | `F.B.D` | father's brother's daughter | चुलत बहीण | चचेरी बहन | cousin sister (via #122 `Par.Sib.D`) | high / high / high |  |
| 115 | `F.Z.S` | father's sister's son | आतेभाऊ | फुफेरा भाई | cousin brother (via #121 `Par.Sib.S`) | high / high / high | आत्येभाऊ is an equally common Marathi spelling. |
| 116 | `F.Z.D` | father's sister's daughter | आतेबहीण | फुफेरी बहन | cousin sister (via #122 `Par.Sib.D`) | high / high / high | आत्येबहीण is an equally common Marathi spelling. |
| 117 | `M.B.S` | mother's brother's son | मामेभाऊ | ममेरा भाई | cousin brother (via #121 `Par.Sib.S`) | high / high / high |  |
| 118 | `M.B.D` | mother's brother's daughter | मामेबहीण | ममेरी बहन | cousin sister (via #122 `Par.Sib.D`) | high / high / high |  |
| 119 | `M.Z.S` | mother's sister's son | मावसभाऊ | मौसेरा भाई | cousin brother (via #121 `Par.Sib.S`) | high / high / high |  |
| 120 | `M.Z.D` | mother's sister's daughter | मावसबहीण | मौसेरी बहन | cousin sister (via #122 `Par.Sib.D`) | high / high / high |  |
| 121 | `Par.Sib.S` | parent's sibling's son | — *पालक यांचे भावंड यांचे मुलगा* | — *माता/पिता के भाई/बहन के बेटे* | cousin brother | — / — / high |  |
| 122 | `Par.Sib.D` | parent's sibling's daughter | — *पालक यांचे भावंड यांचे मुलगी* | — *माता/पिता के भाई/बहन के बेटी* | cousin sister | — / — / high |  |
| 123 | `Par.Sib.C` | parent's sibling's child | — *पालक यांचे भावंड यांचे अपत्य* | — *माता/पिता के भाई/बहन के संतान* | cousin | — / — / high |  |
| 124 | `Par.Sib.S.W` | parent's sibling's son's wife | वहिनी | भाभी | sister-in-law (cousin brother's wife) | medium / medium / high | needs native-speaker review (hi: medium; mr: medium): a cousin brother's wife is usually addressed like an elder brother's wife. |
| 125 | `Par.Sib.D.H` | parent's sibling's daughter's husband | — *पालक यांचे भावंड यांचे मुलगी यांचे पती* | जीजा | brother-in-law (cousin sister's husband) | — / medium / high | needs native-speaker review (hi: medium): a cousin sister's husband is usually addressed like a sister's husband. |
| 126 | `F.W` | father's wife | सावत्र आई | सौतेली माँ | stepmother | high / high / high |  |
| 127 | `M.H` | mother's husband | सावत्र वडील | सौतेले पिता | stepfather | high / high / high |  |
| 128 | `Par.Spo.S` | parent's spouse's son | सावत्र भाऊ | सौतेला भाई | stepbrother | high / high / high |  |
| 129 | `Par.Spo.D` | parent's spouse's daughter | सावत्र बहीण | सौतेली बहन | stepsister | high / high / high |  |
<!-- END GENERATED TABLE -->

## Descriptions when no rule applies

The engine composes a description from step words with one possessive template per language, applied left to right.

| Variant | Template | Example (`W.eZ.H.S`) |
|---|---|---|
| en-IN | `{owner}'s {thing}` | wife's elder sister's husband's son |
| hi | `{owner} के {thing}` | पत्नी के बड़ी बहन के पति के बेटे |
| mr | `{owner} यांचे {thing}` | पत्नी यांचे मोठी बहीण यांचे पती यांचे मुलगा |

**Grammatical gender limitation (please review).** Hindi and Marathi possessives agree with the gender and number of the possessed noun, and Marathi also changes the owner noun into its oblique form. The engine has a single template per language and does not know the gender of each word, so:

- **Hindi:** we use के throughout. It is right before masculine honorific or oblique nouns (पिता के बड़े भाई), but a feminine noun needs की (माँ की बहन, not माँ के बहन) and a masculine singular non-honorific noun needs का. The step words are stored in oblique/honorific forms (बेटे, बड़े भाई, छोटे भाई) so that long chains read as naturally as one template allows.
- **Marathi:** the suggested `{owner}चा {thing}` needs the owner in the oblique case (वडिलांचा, भावाचा, बहिणीचा), which a template cannot produce from the plain word (it would give वडीलचा, भाऊचा). We use the separate honorific possessive यांचे instead, which leaves the owner unchanged. Agreement is still fixed to चे (neuter or honorific); a natural sentence would say पत्नीच्या मोठ्या बहिणीचे पती.

A proper fix needs gender-aware templates in `@ft/kinship`. Until then, reviewers may suggest better templates or word forms. Rules cover all common relationships, so descriptions mostly appear for distant ones.

The word for yourself is *you* / आप / तुम्ही.

## What the engine cannot express yet

These affect which term is shown. They are engine limitations, not pack choices.

- **Link kind is not visible to rules.** A step-parent linked with a `step` parent link, an adoptive or *dattak* parent, and a foster parent all get the plain parent term (बाबा, आई). The path keeps the link kind, so the app can add a qualifier. A step-parent recorded only as the parent's spouse (`F.W`, `M.H`) does get सावत्र/सौतेली terms.
- **Half-siblings** get the same terms as full siblings.
- **Union status is not visible to rules.** A spouse step is `H`/`W` whether the marriage is current, divorced or ended by death, so a divorced woman's former husband is still पती / पति / husband, his later wife is reached as `H.W` and his later children as `H.S` (सावत्र मुलगा / सौतेला बेटा / stepson). For this reason the pack has **no rule for `H.W`**: सवत / सौतन / "co-wife" would claim concurrent marriages, while the path is usually a former or late wife or her successor, so the description ("husband's wife") is shown instead.
- **Cousins' age relative to you** is not available (only siblings carry elder/younger), so cousin terms ignore it.
- **Viewer-sex conditions:** Hindi and Marathi in-law terms that assume a husband (`H.…`) apply only to a female viewer, and those that assume a wife (`W.…`) only to a male viewer; so do Indian English *co-brother* (a man's) and *co-sister* (a woman's). Marathi पुतण्या / पुतणी (a man's brother's children) and भाचा / भाची (a woman's) also depend on the viewer. If the viewer's sex is not recorded, the Indian English term or the description is shown.
- **Family overrides** match the exact path: an override for `F.yZ` (father's younger sister) does not change `F.eZ`.

## Names

- **Marathi (`mr`):** *Given + middle + Surname*, where the middle name is computed from the tree, never typed twice:
  - an unmarried woman: her father's given name (अनिता सुरेश जोशी);
  - a married woman: her current husband's given name, with her married record (माधुरी संजय जोशी); her birth record keeps the maiden pattern (माधुरी श्रीकांत देशमुख);
  - a man: his father's given name, married or not (संजय सुरेश जोशी). The plan said "father's name when unmarried"; applied to men that would drop the father's name at marriage, which is not Marathi practice, so men have their own rule. **Please confirm.**
  - Known gaps: a **widow** or divorced woman has no *current* husband, so her middle name falls back to her father's name (most families would keep the late husband's name). A **dattak** son's computed middle name reads only birth links, so the adoptive father's name must be stored in his name record (the fixture does this).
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

1. Marathi: father's sister's husband — मामा or आतोबा? Mother's sister's husband — काका, मावसा or मावसोबा?
2. Marathi: a woman's sister's husband — भाऊजी, दाजी or जिजाजी? A man's sister's husband — मेहुणा?
3. Marathi: husband's elder brother — दीर, मोठे दीर or भाऊजी?
4. Marathi: is a woman's brother's son her भाचा (and a man's his पुतण्या)?
5. Hindi: an elder brother's term for his younger brother's wife — बहू, भयहू, भावज, or her name?
6. Hindi: father's mother's parents and mother's mother's parents — परदादा/परदादी or परनाना/परनानी?
7. Indian English: are the bracketed qualifiers ("uncle (father's elder brother)") helpful, or should labels be just "uncle" / "aunt"?
8. Fallback grammar: is `{owner} यांचे {thing}` acceptable Marathi, or is there a better single template?
