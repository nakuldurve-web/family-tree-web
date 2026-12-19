# Southeast Asian Markets for a Private, Collaborative Family-Tree App with Culture Packs (Vietnam, Philippines, Indonesia, Malaysia, Thailand), as of December 2026

Method note: research was done on 2026-12-19 through web search. App-store pages could not be opened from this session, so every app detail here comes from search-result summaries of store listings and developers' own descriptions. Treat ratings and features as unverified. Data older than 2025 is marked with its year.

## 1. Living lineage and family traditions: how actively are they practised?

### Takeaway
Vietnam has the strongest written-lineage tradition: clan genealogy books (gia phả), death-anniversary reminders and clan gatherings, and local apps already build features around them. Batak (Indonesia) tarombo is a strong patrilineal clan-genealogy tradition but a small niche. The Philippines, Malaysia and Thailand have lively extended-family customs but a weaker written-lineage culture. Their opportunity is more about naming and kinship complexity and events than about genealogy books.

### Cited Findings
**Vietnam**
- A May 2025 Pháp Luật / Dân Việt report says "in Vietnamese society every clan (dòng họ) has a gia phả". It also says clans gather at ancestral halls on the 15th day of the 1st and 7th lunar months — [Dân Việt](https://danviet.vn/o-viet-nam-vi-sao-dong-ho-nao-cung-co-gia-pha-d1333020.html)
- The HCMC Genealogy Research and Practice Centre reported 130 gia phả compiled for clan branches over 20 years. The Tuổi Trẻ snippet is undated — [Tuổi Trẻ](https://tuoitre.vn/lap-gia-pha.html)
- Students at FPT University (Hanoi) built "Gia Phả Số", an AI app and website for drawing family trees, storing photos and stories, and checking kinship relations. Its stated aim is to move records beyond paper books. This is a student graduation project — [Báo Văn Hóa](https://baovanhoa.vn/nhip-song-so/sinh-vien-phat-trien-ung-dung-ai-so-hoa-gia-pha-luu-giu-coi-nguon-248267.html)
- Diaspora angle: war, shifting borders and name changes (English or French spellings, lost diacritics) caused records to be lost. This explains why overseas families value digital tools — [MyHeritage blog, Sept 2025](https://blog.myheritage.com/2025/09/being-vietnamese-traditions-and-genealogy)
- Local apps list death-anniversary (giỗ chạp) reminders and lunar dates as core features (see Section 3). This is indirect evidence that đám giỗ is actively practised and that people want help remembering the dates — [Gia Phả 4.0 listing](https://apps.apple.com/us/app/id1481584566); [Kintree listing](https://apps.apple.com/us/app/-/id6758687235)

**Indonesia: Batak and Minangkabau**
- Tarombo is Batak genealogy. It traces patrilineal lineage back to Si Raja Batak and is used to place a person within a clan (marga) — [detik.com](https://www.detik.com/sumut/budaya/d-7414537/mengenal-tarombo-silsilah-keluarga-dan-nama-marga-di-suku-batak/amp); [Wikipedia: Tarombo](https://en.wikipedia.com/wiki/Tarombo)
- An Indonesian study says the custom has begun to disappear among Toba Batak because family data is hard to find and genealogies keep growing. That is a pain point a digital tool could address — [Universitas Hasanuddin repository](https://repository.unhas.ac.id/55482/2/F081211031-1-2.pdf)
- Minangkabau: inheritance of communal property passes only through females, and the mother's brother handles inheritance matters. Members of a suku (matrilineal clan) are expected to marry outside it. Some scholars see a slow shift toward patrilineal orientation over about 150 years. The source PDF is partly garbled — [Univ. of Missouri DICE ethnography summary](https://dice.missouri.edu/assets/docs/austronesia/Minangkabau.pdf)

**Philippines**
- Filipinos customarily carry a middle name, which is normally the mother's maiden surname. A child born out of wedlock takes the mother's surname as surname and has no middle name — [Wikipedia: Filipino middle names](https://en.wikipedia.org/wiki/Filipino_middle_names); [Supreme Court e-Library (Astorga case)](https://elibrary.judiciary.gov.ph/thebookshelf/showdocs/4/43773); [DFA naming info sheet](https://bernepe.dfa.gov.ph/images/Info_Sheet_on_Names_Format_under_Philippine_laws.pdf)

**Malaysia (Malay)**
- A Malay name is a personal name, then bin or binti, then the father's personal name. There is no inherited family surname: the last element changes every generation. Use is regulated by the National Registration Department (2009 order), and it is sometimes abbreviated A/L and A/P — [Wikipedia: Malaysian names](https://en.wikipedia.org/wiki/Malaysian_names); [Malay Mail, 2017](https://www.malaymail.com/news/malaysia/2017/01/10/why-malaysian-muslims-have-bin-or-binti-in-theirnames/1289625)

**Thailand**
- Surnames became legally required only with the 1913 Surname Act. Duplicate surnames are banned, which led to long, unique surnames that now act as near-unique family identifiers. The 2002 Personal Name Act lets married women choose whether to take the husband's surname — [Library of Congress blog, July 2025](https://blogs.loc.gov/law/2025/07/understanding-thai-names-law-and-culture/); [Wikipedia: Thai name](https://en.wikipedia.org/wiki/Thai_name)
- Most Thais are known by a nickname (chue len) given at birth. Genealogists warn that nicknames get mistaken for given names in records — [TBS News](https://www.tbsnews.net/worldbiz/asia/beyond-id-card-inside-thailands-unique-culture-nicknames-1314456); [MyHeritage wiki: Thai surnames](https://www.myheritage.com/wiki/Thai_surnames)

### Inferences
- Vietnam (including the diaspora) fits the product best: a living written-lineage tradition, a recurring calendar need (lunar death anniversaries and clan gatherings) that matches the "anniversary reminders + calendars" culture-pack concept, and visible demand for digitizing gia phả.
- Batak tarombo fits a clan-and-marga pack well, but the population is small. It could work as a sub-pack inside an Indonesia pack rather than as its own market.
- Thai unique surnames make Thai trees less ambiguous. Since lineage records start only in 1913, Thai trees will tend to be shallow and the value will sit in living-family coordination.

### Gaps
- No sourced figures on how many Vietnamese households keep a gia phả, or on đám giỗ frequency. The search on đám giỗ returned nothing usable.
- No sourced material on Filipino compadrazgo (ninong/ninang) practice or how widespread it is. Searches returned only naming results. Godparent links are still a likely need for a custom relationship type, but this is unverified here.
- I found no VnExpress, Inquirer, Jakarta Post, The Star or Bangkok Post coverage of genealogy trends.

## 2. Kinship-term complexity and the data a relationship engine needs

### Takeaway
Vietnamese has the most demanding kinship terms in this group. Terms encode side of family (paternal or maternal), relative age compared with the parent, and gender, and Vietnamese pronouns are kin terms. The engine therefore needs birth order or relative age, parent side, and in-law links. The other cultures need mostly naming-model flexibility (Malay patronymics, Filipino middle names, Thai nicknames, Batak marga, Minangkabau matrilineal clan) plus elder/younger sibling terms.

### Cited Findings
- Vietnamese uncle and aunt terms split by parent side and age: chú (father's younger brother), cậu (mother's younger brother), cô (father's younger sister), dì (mother's younger sister), bác (parent's elder sibling), dượng (husband of an aunt). Grandparents are marked nội (paternal) or ngoại (maternal) — [Omniglot: Vietnamese family words](https://omniglot.com/language/kinship/vietnamese.htm); [MSU Open Books Vietnamese culture notes](https://openbooks.lib.msu.edu/vietnamese/chapter/u6-culture-notes/)
- Vietnamese kinship is described as a highly elaborated system encoding age, gender, lineage and hierarchy — [VJOL comparative English–Vietnamese kinship paper](https://vjol.vista.gov.vn/tctbgd/en/article/view/124186)
- Vietnamese uses kin terms as everyday pronouns ("pulling rank with pronouns") — [Substack: Pulling rank with pronouns](https://connla.substack.com/p/pulling-rank-with-pronouns)
- A comparative study of kinship terms in Thai and Vietnamese exists. Thai terms such as phi (elder) and nong (younger) mark relative age and are also used loosely for close non-kin — [SciTePress 2018 comparative study](https://scitepress.org/publishedPapers/2018/100052/pdf/index.html); [Ling App](https://ling-app.com/blog/names-in-thai/)
- Malay patronymic names mean the last name element changes each generation, not a surname — [Wikipedia: Malaysian names](https://en.wikipedia.org/wiki/Malaysian_names)
- Filipino middle name equals the mother's maiden surname, with exceptions for children born out of wedlock — [Wikipedia: Filipino middle names](https://en.wikipedia.org/wiki/Filipino_middle_names)
- Batak marga is inherited patrilineally. Minangkabau suku is inherited matrilineally, with suku exogamy — [Wikipedia: Marga (Batak)](https://en.wikipedia.com/wiki/Marga_(Batak)); [DICE Minangkabau](https://dice.missouri.edu/assets/docs/austronesia/Minangkabau.pdf)

### Inferences
Data the relationship engine needs, by culture:
- **All:** birth order among siblings, or birth dates good enough to compare ages. This includes the parents' siblings, because Vietnamese bác versus chú/cô depends on age relative to the parent. A "relative age unknown" state is needed for when dates are missing.
- **Vietnam:** paternal or maternal path; spouse-of-aunt or spouse-of-uncle terms (dượng, thím, mợ); lunar death date (ngày giỗ) as a first-class field; clan (họ) and branch (chi, nhánh) grouping; generation number (đời) counted from the founding ancestor.
- **Philippines:** middle-name field derived from the mother's maiden surname, with an override; godparent (ninong/ninang) relationship type that is not blood or marriage; kuya and ate elder-sibling honorifics (unverified here).
- **Malaysia (Malay):** a name model with no surname, where bin/binti plus the father's name is generated from the father node. Searches must not assume a family surname. A/L and A/P variants are needed for Malaysian Indians.
- **Indonesia:** marga field inherited down the patriline (Batak); matrilineal clan field inherited down the matriline (Minangkabau). Many Javanese use a single name; this was not researched here.
- **Thailand:** nickname as a first-class field; optional royal-granted surname history; phi/nong elder/younger forms.
- A culture-neutral core that stores relative age, parent side, gender, and blood/marriage/spiritual edge types can support all five packs. The packs would only map these paths to terms and fields.

### Gaps
- No full, sourced Thai, Tagalog, Bahasa or Malay kinship-term tables were retrieved. A linguist review or native-speaker validation is recommended.

## 3. Existing local apps and services, and whether global players localize

### Takeaway
The Vietnamese gia phả app market is crowded with small, low-rated apps (often a handful of ratings). It shows demand but no dominant collaborative product. FamilySearch offers a free Vietnamese interface. Indonesia (Batak) has only pre-launch or academic projects. No dedicated Filipino, Malay or Thai family-tree apps turned up.

### Cited Findings (from search summaries of store listings; app-store pages blocked in this session)
- **Gia Phả 4.0** (iPad, free with in-app purchases): member lists, trees by branch (chi, nhánh), events, weddings, funerals, death-anniversary (Giỗ Chạp) reminders. Only 4 ratings, averaging 2.8/5 — [App Store listing via search](https://apps.apple.com/us/app/id1481584566)
- **Gia phả Việt** (iPhone, free): clan tree lookup, important death anniversaries, automatic birthday announcements — [App Store listing via search](https://apps.apple.com/id/app/id1635719475)
- **VNGP / vietnamgiapha.com**: free, open-source desktop editor for Vietnamese genealogy books that syncs with the Việt Nam Gia Phả website — [SourceForge](https://www.sourceforge.net/p/vngp)
- **Kintree** (English and Vietnamese): lunar-date calendar support. Data stays on the device by default; cloud sync needs Premium; JSON export and import — [App Store listing via search](https://apps.apple.com/us/app/-/id6758687235)
- **MyFamilyTree** (Vietnamese developer, free with in-app purchases, 44 ratings) — [App Store listing via search](https://apps.apple.com/app/id6502604080)
- **Gia Phả Số** (FPT University student project, AI-assisted tree drawing and kinship checking) — [Báo Văn Hóa](https://baovanhoa.vn/nhip-song-so/sinh-vien-phat-trien-ung-dung-ai-so-hoa-gia-pha-luu-giu-coi-nguon-248267.html)
- **FamilySearch** offers its Family Tree app and site in Vietnamese, free, with record matching — [FamilySearch Vietnamese mobile apps page](https://www.familysearch.org/vi/mobile-apps/)
- **MyHeritage** publishes Vietnamese-heritage content aimed at diaspora users — [MyHeritage blog, Sept 2025](https://blog.myheritage.com/2025/09/being-vietnamese-traditions-and-genealogy)
- **Tarombo Batak** (Product Hunt): pitched as a collaborative, "Wikipedia-like" Batak genealogy platform with clan directories. The listing asked visitors to "Notify me", so its launch status is unconfirmed — [Product Hunt](https://www.producthunt.com/products/tarombo-batak)
- Academic and open-source tarombo and silsilah systems exist, such as a web-based Toba Batak marga compilation system and an open-source "silsilah" app on GitHub — [JUSIKOM paper](https://jurnal.unprimdn.ac.id/index.php/JUSIKOM/article/view/565); [GitHub imie/silsilah](https://github.com/imie/silsilah)

### Inferences
- In Vietnam, competitors are fragmented, small and mostly single-user or device-bound. A polished, private, invite-to-claim collaborative product with lunar giỗ reminders and Vietnamese kinship terms would stand out.
- Global players localize the interface language (FamilySearch Vietnamese) but showed no evidence of culture-specific kinship terms or lunar death-anniversary logic.

### Gaps
- No pricing, download counts or MAU for any Vietnamese gia phả app; the store pages were blocked.
- No search was done specifically for Filipino, Thai or Malay family-tree apps beyond the general searches, so a niche app may exist. Ancestry and MyHeritage localization into Tagalog, Thai or Bahasa was not verified.

## 4. Market signals: population, diaspora, willingness to pay

### Takeaway
The diasporas are large and wealthy: Filipino Americans number about 4.6M and Vietnamese Americans about 2.2–2.3M (2023), and both sit in markets used to subscriptions. They are likely the best paying segment. In-country app spending in Southeast Asia is modest, with $5.3B total regional app revenue in 2025, and non-gaming apps have only recently overtaken games. Plan on ad-funded or low-price tiers at home and diaspora-led paid conversion.

### Cited Findings
- Vietnamese in the US: about 2.2M (2023 ACS, alone or in combination), with about 770K in California, followed by Texas, Washington, Florida and Georgia. A Pew variant cites 2.3M. Vietnamese are the 4th-largest Asian origin group in the US — [Pew fact sheet](https://www.pewresearch.org/race-and-ethnicity/fact-sheet/asian-americans-vietnamese-in-the-u-s/); [Pew 2024 survey snapshot](https://www.pewresearch.org/race-and-ethnicity/2024/08/06/vietnamese-americans-a-survey-data-snapshot/)
- Filipinos in the US: about 4.6M (2023 ACS, alone or in combination), 47% of them immigrants (about 2M) — [Pew fact sheet](https://www.pewresearch.org/race-and-ethnicity/fact-sheet/asian-americans-filipinos-in-the-u-s/); [MPI 2025](https://www.migrationpolicy.org/article/filipino-immigrants-united-states-2025)
- Overseas Filipino Workers: 2.19M in 2024 (PSA), up 1.5%, with P262.2B in cash remittances. The 2025 PSA survey estimated 2.05M OFWs for April–September 2025, which is not comparable to the full-year figure — [Philstar, Dec 2025](https://www.philstar.com/business/2025/12/19/2495253/ofws-rise-219-million-2024-psa); [Inquirer](https://globalnation.inquirer.net/?p=302711); [Wikipedia: OFW](https://en.wikipedia.org/wiki/Overseas_Filipino_Worker)
- Southeast Asia's 2025 mobile app revenue was $5.3B, with 18.1B downloads — [Mobile Marketing Reads](https://www.mobilemarketingreads.com/southeast-asia-mobile-app-revenue-reaches-5-3b-as-downloads-hit-18-1-billion-in-2025/?amp=1)
- Sensor Tower: non-gaming apps have overtaken games as the region's revenue-generating genre — [e27, Oct 2025](https://e27.co/sensortower-non-gaming-mobile-apps-have-taken-over-sea-as-revenue-generating-genre-20251029/)
- Q1 2025 mobile game in-app purchase revenue: Thailand $162M, Indonesia $118M, Malaysia $103M. Downloads: Indonesia 870M, Philippines 366M, Vietnam 329M. This is a rough proxy for spending propensity: Thailand and Malaysia spend more per user, while Indonesia, the Philippines and Vietnam are volume markets — [Gamedev Reports / Sensor Tower](https://gamedevreports.substack.com/p/sensor-tower-southeast-asia-mobile); [iTiger](https://www.itiger.com/news/1163935920)
- About one-third of regional players prefer paying outside app stores (Niko Partners, as cited) — [icon-era](https://icon-era.com/statistics/southeast-asia-mobile-gaming/)

### Inferences
- The Vietnamese diaspora (US about 2.2M, plus Australia, France and Canada, not sourced here) combines high willingness to pay, a strong lineage tradition and a felt loss of records. That makes it arguably the best first SEA target, with Vietnam itself as the free and ad-supported base whose members are invited by diaspora payers.
- Filipinos: the largest diaspora (4.6M in the US, plus OFWs spread across the Middle East and Asia). Families scattered across countries naturally need a "private tree shared over Messenger" product, but the written-genealogy culture is weaker.
- Off-store payment preferences suggest web checkout matters in SEA.

### Gaps
- No 2025–2026 sourced figures for population, smartphone penetration or non-game subscription spending by country (Vietnam, Philippines, Indonesia, Malaysia, Thailand). The Sensor Tower "State of Mobile Southeast Asia 2026" report was not retrieved: https://sensortower.com/blog/state-of-mobile-southeast-asia-2026
- No CFO total stock of overseas Filipinos (the commonly cited figure of about 10M is unverified), and no sourced Vietnamese diaspora totals outside the US.

## 5. Dominant messaging apps (invite-link channel)

### Takeaway
Invite links must render well and deep-link from Zalo (Vietnam), Messenger and Viber (Philippines), WhatsApp (Indonesia and Malaysia) and LINE (Thailand).

### Cited Findings
- Vietnam: Zalo ranks first among messaging services (Cloudflare 2025 year-end report), followed by WhatsApp, Telegram and Viber. Zalo self-reports 78.3M MAU and about 2B messages per day in H1 2025 (company figure). Infobip reports penetration of 85% for Zalo, 45% for Messenger and 26% for Viber — [VnExpress](https://e.vnexpress.net/news/tech/tech-news/whatsapp-viber-emerge-as-vietnam-s-two-most-downloaded-applications-5001483.html); [Zalo](https://zalo.me/en/product/zalo); [Infobip](https://www.infobip.com/blog/most-popular-messaging-apps-by-country?blaid=8220698)
- In January 2026 VnExpress reported that Zalo fell out of the top 30 iOS downloads after new service terms, while WhatsApp and Viber became the most downloaded apps. Zalo remained the most-used app — [VnExpress](https://e.vnexpress.net/news/tech/tech-news/whatsapp-viber-emerge-as-vietnam-s-two-most-downloaded-applications-5001483.html)
- Philippines: Messenger 95%, Viber 71%, WhatsApp 40% (Infobip) — [Infobip](https://www.infobip.com/blog/most-popular-messaging-apps-by-country?blaid=8220698)
- Thailand: LINE is the #1 messaging app — [Similarweb](https://www.similarweb.com/blog/research/market-research/messaging-apps/)
- Indonesia: WhatsApp 65%, Instagram 45%, Telegram 30%, Messenger 30%, LINE 15% (Infobip) — [Infobip](https://www.infobip.com/blog/most-popular-messaging-apps-by-country?blaid=8220698)

### Inferences
- Messenger-agnostic link sharing fits all five markets. Test Open Graph previews and in-app browser behaviour on Zalo, LINE, Viber and Messenger, not only WhatsApp.
- Zalo's 2026 terms controversy shows Vietnamese users are sensitive to data terms, which supports positioning on privacy.

### Gaps
- No sourced Malaysia-specific messaging shares were retrieved; WhatsApp dominance is widely reported but was not verified here. The penetration figures mix methodologies and dates.

## 6. Legal constraints (non-user relatives' data, minors, cross-border transfer)

### Takeaway
Vietnam is the most demanding regime. Its PDP Law (in force since 1 January 2026) treats overseas cloud hosting as cross-border transfer, which needs an impact assessment filed with the Ministry of Public Security, with fines up to 5% of revenue. Decree 53 data localization could also be triggered. Indonesia's implementing regulation (GR 33/2026) takes effect on 16 January 2027, but its agency is not yet set up. Malaysia's amended PDPA (2025) requires a DPO, breach notification and cross-border transfer conditions. Thailand requires parental consent for children under 10. In the Philippines the 2012 DPA still applies, with amendments only proposed.

### Cited Findings
**Vietnam**
- The PDP Law (Law 91/2025/QH15) was passed on 26 June 2025 and took effect on 1 January 2026. Guiding Decree 356/2025/ND-CP took effect on 31 December 2025. It replaces Decree 13/2023 — [CMS](https://cms.law/en/int/legal-updates/demystifying-vietnam-s-new-laws-regulating-data-and-navigating-key-compliance-for-businesses); [FPF Jan 2026 issue brief](https://fpf.org/wp-content/uploads/2026/01/January-2026-FPF-Issue-Brief-Making-Sense-of-Vietnams-Latest-Data-Protection-and-Governance-Regime-1.pdf); [Baker McKenzie, Oct 2025](https://www.bakermckenzie.com/en/insight/publications/alerts/2025/10/vietnam-decoding-the-pdp-law-gdpr-inspired-rules-with-local-twist)
- "Cross-border transfer" is broadly defined and includes processing data collected in Vietnam on overseas cloud or servers. The business must prepare a cross-border transfer impact assessment and file it with the Ministry of Public Security within 60 days. This is not an approval step, but the ministry may restrict transfers on national-security grounds — [CMS](https://cms.law/en/int/legal-updates/demystifying-vietnam-s-new-laws-regulating-data-and-navigating-key-compliance-for-businesses); [Tilleke](https://www.tilleke.com/insights/vietnams-new-personal-data-protection-law-a-closer-look/37/)
- Cross-border violations carry fines of up to 5% of the prior year's revenue or VND 3 billion. Sources word whether it is the higher of the two or a cap differently — [EY, July 2025](https://www.ey.com/en_vn/technical/tax/tax-and-law-updates/legal-alert-july-2025-personal-data-protection-law); [KPMG](https://kpmg.com/vn/en/home/insights/2025/06/vietnam-new-personal-data-protection-law.html)
- Decree 53/2022 (Cybersecurity Law), in force since 1 October 2022: foreign enterprises in 10 listed service categories must store regulated data in Vietnam and open a local branch, but only after an order from the Ministry of Public Security, typically following non-compliance. Domestic enterprises must always localize. Minimum storage is 24 months. Offshore mirroring may be permitted — [US ITA](https://www.trade.gov/market-intelligence/vietnam-cybersecurity-data-localization-requirements); [Allens, 2022](https://www.allens.com.au/insights-news/insights/2022/08/Vietnam-issues-new-guidance-on-data-localisation-requirement/); [Tilleke](https://www.tilleke.com/insights/decree-53-provides-long-awaited-guidance-on-implementation-of-vietnams-cybersecurity-law/7/)

**Indonesia**
- Government Regulation 33/2026 implementing PDP Law 27/2022 was promulgated on 16 July 2026 and takes effect on 16 January 2027 — [RSM Indonesia](https://www.rsm.global/indonesia/en/node/439); [RSM PDF](https://www.rsm.global/indonesia/sites/default/files/media/publications/Client%20Alert/2026/RSM%20Indonesia%20Client%20Alert%20-%20PP%20332026%20Six%20Implementation%20Priorities%20before%2016%20January%202027.pdf); [Rödl & Partner, Nov 2026](https://www.roedl.com/en/insights/major-data-privacy-development-indonesia-enacts-implementing-regulation-for-the-pdp-law-gr33-2026/)
- Cross-border transfers follow a tiered basis: adequacy, then appropriate safeguards, then consent. Firms should not assume GDPR arrangements are enough — [Norton Rose Fulbright](https://www.nortonrosefulbright.com/en/knowledge/publications/cbf424ee/indonesias-new-personal-data-protection-rules); [DFDL](https://www.dfdl.com/insights/content-hub/articles/indonesia-personal-data-protection-law-gr-33-2026/)
- The Data Protection Agency had not been established as of September 2026, and transfer procedures depend on it — [MLex](https://www.mlex.com/mlex/data-privacy-security/articles/2520542/indonesia-sets-detailed-data-protection-rules-but-enforcement-gaps-remain); [Jakarta Post](https://thejakartapost.com/business/2026/09/06/new-data-rules-could-unlock-cross-border-data-flows); [Rajah & Tann](https://www.rajahtannasia.com/?p=188802)

**Malaysia**
- The PDPA (Amendment) Act 2024 came in stages. Cross-border transfer and processor obligations started on 1 April 2025. Mandatory DPO appointment (for controllers and processors), breach notification to the Commissioner, and data portability started on 1 June 2025. The transfer whitelist was replaced by the conditions in the Cross-Border Personal Data Transfer Guidelines 03/2025 (29 April 2025) — [Mayer Brown, July 2025](https://www.mayerbrown.com/en/insights/publications/2025/07/from-legislative-reform-to-practical-guidance-key-amendments-to-malaysias-pdpa-and-the-launch-of-cross-border-transfer-guidelines); [Baker McKenzie](https://insightplus.bakermckenzie.com/bm/data-technology/malaysia-personal-data-protection-amendment-act-2024-to-come-into-force); [FPF](https://fpf.org/blog/malaysia-charts-its-digital-course-a-guide-to-the-new-frameworks-for-data-protection-and-ai-ethics/)

**Thailand**
- Parental consent is always required for children under 10. For ages 10 to under 20, it is generally not required unless the minor lacks legal capacity. Note that this is a secondary summary; check the PDPA Section 20 text — [PwC overview](https://legal.pwc.de/content/im-fokus/thailand-global-data-protection-law-overview.pdf)
- Transfers abroad require an adequate destination or safeguards (BCRs or SCCs) — [HSF Kramer](https://www.hsfkramer.com/notes/data/2025-posts/pdpa-fines-and-firsts-a-6-year-timeline-of-thailands-data-privacy-enforcement)
- Enforcement is rising. On 1 August 2025 the PDPC announced eight fines across five cases, totalling about THB 21.5M (individual fines from THB 50K to 2M) — [Tilleke](https://www.tilleke.com/insights/more-than-a-warning-eight-serious-fines-imposed-in-thai-data-protection-cases/19/); [HSF Kramer](https://www.hsfkramer.com/notes/data/2025-posts/pdpa-fines-and-firsts-a-6-year-timeline-of-thailands-data-privacy-enforcement)

**Philippines**
- The 2012 Data Privacy Act still applies. The NPC prepared amendments in October 2025 to widen enforcement and add lawful bases, but they are not confirmed as enacted. 2026 NPC advisories: 2026-01 (scraping of public data is fully subject to the DPA, and a privacy impact assessment is required) and 2026-02 (breach notifications through the Data Breach Notification Management System). Draft PIA guidelines went to consultation in August 2026 — [IAPP](https://iapp.org/news/b/npc-seeks-amendments-to-data-privacy-act); [Baker McKenzie, May 2026](https://www.bakermckenzie.com/en/insight/publications/2026/05/philippines-npc-tightens-rules-on-data-scraping); [MLex](https://www.mlex.com/articles/2511389/philippines-privacy-regulator-proposes-updated-privacy-impact-assessment-guidelines); [Rajah & Tann Q2 2026](https://www.rajahtannasia.com/viewpoints/regional-round-up-philippines-q2-2026/)

### Inferences
- **Vietnam:** hosting on Cloudflare (global edge, non-Vietnam origin) almost certainly counts as cross-border transfer. Expect a cross-border impact assessment (plus a processing impact assessment) filed with the Ministry of Public Security, Vietnamese-language notices, and a registered contact point. Decree 53 localization is a tail risk that applies only if the Ministry issues an order. Data about relatives who are not users (living people added by others) is the hardest issue: the PDP Law is consent-centric, so features like "claim your node", restricting living non-users to the tree's private members, and easy deletion or objection help. Get local counsel before launching in Vietnam. A diaspora-first approach (users outside Vietnam) lowers the exposure but does not remove it if Vietnamese residents' data is collected.
- **Indonesia:** compliance target date is 16 January 2027. Without an agency, cross-border mechanics are uncertain. Consent is the fallback transfer basis, which is awkward for relatives who are not users.
- **Malaysia:** a DPO appointment and a breach-notification process are needed if the app counts as a data controller for Malaysian users. The cross-border transfer conditions are workable.
- **Thailand:** age-gating and parental consent for children under 10 are needed. Minors' nodes added by parents should be private by default.
- **Philippines:** the stable, GDPR-like regime is the lowest legal friction of the five.

### Gaps
- Child-consent ages under Vietnam's PDP Law (Decree 13/2023 required consent from children aged 7 and over, plus a parent, according to prior knowledge; not verified this session), Indonesia GR 33/2026, Malaysia and the Philippines were not confirmed.
- No source addressed deceased persons' data or genealogy-specific exemptions in any of the five regimes.

## 7. Cultural sensitivities

### Takeaway
Sourced evidence was thin. Main themes: Vietnamese diaspora and homeland political sensitivities, Malay Muslim naming rules, matrilineal and patrilineal clan structures that should not be forced into one model, and the 2026 sensitivity of Vietnamese users to data terms.

### Cited Findings
- Vietnamese diaspora record loss is tied to war and shifting borders. Wartime and refugee history is part of family narratives — [MyHeritage blog, Sept 2025](https://blog.myheritage.com/2025/09/being-vietnamese-traditions-and-genealogy)
- Bin/binti use is regulated in Malaysia and debated for Muslim converts — [Malay Mail, 2017](https://www.malaymail.com/news/malaysia/2017/01/09/muslims-converts-need-not-include-bin-binti-in-their-names-evangelical-grou/1288493)
- Minangkabau matriliny versus a gradual patrilineal shift, and Batak strict patrilineal marga — [DICE Minangkabau](https://dice.missouri.edu/assets/docs/austronesia/Minangkabau.pdf); [Wikipedia: Marga (Batak)](https://en.wikipedia.com/wiki/Marga_(Batak))
- Users reacted to Zalo's new service terms in 2026 — [VnExpress](https://e.vnexpress.net/news/tech/tech-news/whatsapp-viber-emerge-as-vietnam-s-two-most-downloaded-applications-5001483.html)

### Inferences
- Avoid political flags and symbols in Vietnamese packs (the diaspora largely identifies with the pre-1975 South), and let users choose how to label places and dates. This is inference, not sourced here.
- Use patrilineal clan views (Vietnamese họ, Batak marga) as optional lenses, not hard rules, so that daughters' lines and maternal kin are not erased. This matters in Minangkabau families and for modern users.
- Illegitimacy (Filipino middle-name rules), adoption, and religion and conversion (Malay names) are sensitive. Fields need privacy controls and gentle defaults.

### Gaps
- No sourced material on Thai, Filipino or Indonesian taboos about recording the dead, or on adoption and illegitimacy norms in genealogy apps.

---

## Suggested ranking for SEA culture packs after India (inference from the above)
1. **Vietnamese (diaspora-first, then Vietnam):** strongest lineage tradition, a clear lunar giỗ calendar need, the most complex kinship terms (a real differentiator), fragmented weak competition, and a wealthy US diaspora (about 2.2M). The main risk is Vietnam's PDP Law cross-border filing; consider launching to the diaspora before marketing inside Vietnam.
2. **Filipino:** largest diaspora (US 4.6M plus 2.19M OFWs), English-friendly, lowest legal friction, Messenger and Viber distribution. The pack would include middle-name logic, godparents and elder-sibling honorifics. Weaker written-genealogy pull.
3. **Indonesian (Batak marga and Minangkabau sub-packs):** largest population and a distinctive clan-genealogy niche with no established app, but low willingness to pay and legal uncertainty until the agency exists (GR 33/2026 effective January 2027).
4. **Malay (Malaysia):** small market, higher spending power, a clear PDPA regime. The pack is mostly naming-model (bin/binti) work.
5. **Thai:** high app spending per user and LINE distribution, but shallow surname history (since 1913) and weak lineage-book culture. The pack would be nickname and elder/younger terms.
