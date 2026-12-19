# Monetization Economics and Constraints for an India-First Freemium Family-Tree App (as of Dec 2026)

Research note: in this session, direct page fetches were blocked for support.google.com, revenuecat.com and developers.cloudflare.com, which are not on the session's network allowlist. Findings below come from search-result extracts of those pages and of secondary sources. Exact figures, especially fee percentages and Cloudflare rates, should be checked on the live pages before any financial model is finalized. Items marked "general knowledge, unverified here" were not confirmed by a source in this session.

## 1. Ad revenue: India eCPM/ARPDAU, and the cost of non-personalized ads

### Takeaway
India eCPMs are a small fraction of Tier-1 rates: roughly $0.8-1.5 blended on AdMob, with banners at the bottom. There is no public benchmark for how much non-personalized ads (NPA) cost you, and Google tells publishers to measure it in their own reports. For a low-frequency utility app, ad revenue per user is likely to be a few US cents per month at most.

### Cited Findings
- AdMob's India eCPM is put at about $0.80-1.50, and rewarded and interstitial formats pay notably more in Tier-1 markets than in India — [cas.ai](https://cas.ai/?p=11066)
- Per-format AdMob CPMs reported for an India-focused Android app: banner $1.05, interstitial $1.88, rewarded video $1.85. The source does not clearly say these are India-only, so treat them with caution — [Multibagg](https://www.multibagg.ai/market-pulse/articles/cpm-gap-india-global-rates-cmrhgo9uahz46nw0juq794cd0)
- Global AdMob ranges, not India: banner $0.20-0.80, interstitial $2.50-5.00, rewarded $8-18 (Sept 2025) — [Playwire](https://www.playwire.com/blog/admob-ecpm-benchmarks-what-publishers-should-expect)
- Global format ranking by eCPM: rewarded > interstitial > splash > native > banner (2025 H1, games-focused) — [TopOn 2025 H1 report](https://mores.toponad.com/reports/TopOn%20Global%20Mobile%20Games%20Monetization%20Report%20_%202025%20H1.pdf)
- One 2026 benchmark notes that Android rewarded video eCPM in India fell 5.18%; the period is unclear — [Playio](https://blog.playio.co/mobile-game-ecpm-benchmarks-2026)
- Other eCPM benchmark sources (not fetched): [Appodeal mobile eCPM report, Q4 2024](https://appodeal.com/the-mobile-ecpm-report-updated-q4-2024-view); [Business of Apps CPM rates](https://www.businessofapps.com/guide/mobile-app-advertising-cpm-rates/)
- AdMob NPA definition: ads not based on a user's past behaviour, targeted only on context such as coarse current location and app content. Google gives no benchmark for the eCPM gap; publishers compare "Non-personalized ads" against "No restriction" traffic in AdMob reports, and Google notes that lower eCPM can come with more impressions, so total earnings may not fall by the same amount — [AdMob Help 10922726](https://support.google.com/admob/answer/10922726?hl=en)
- For NPA bid requests, user identifiers (google_user_id, hosted match data, device advertising IDs, session_id) are stripped from bid requests, which reduces demand from programmatic buyers — [AdMob Help](https://support.google.com/admob/answer/10979428?hl=en)
- AdMob publishes an in-console benchmark report built from aggregated, anonymized network data. This is the best way to get category- and country-specific figures — [AdMob Help 14659812](https://support.google.com/admob/answer/14659812)

### Inferences
- Illustrative ARPDAU: at about $1 eCPM, a DAU who sees 3 banners and 0.5 interstitials (about $1.9 eCPM) generates about (3 x $1 + 0.5 x $1.9) / 1000, or about $0.004 per day. If NPA cuts eCPM by a guessed 30-50% (assumption, not sourced), that becomes about $0.002-0.003 per DAU-day.
- A family tree is visited occasionally: monthly active users might average a few sessions a month. Ad revenue per MAU is then likely in the range of ₹0.5-3 per month ($0.006-0.04). Ads alone will not fund meaningful development. They are a light offset, and they create a reason to upgrade ("remove ads").
- Rewarded ads, for example "watch an ad to unlock one more collaborator or one more photo upload", probably pay best per impression and fit a free tier with limits on cloud collaboration better than interstitials. Interstitials would harm a sentimental, family-oriented experience.
- Running NPA-only also lowers compliance risk, given the DPDP ban on tracking or targeted ads to children and the Play Families requirements (see sections 4 and 5).

### Gaps
- No credible public figure for the NPA vs personalized eCPM gap in India. Older GDPR-era industry estimates exist but were not verified here.
- No India-specific eCPMs found for utility or lifestyle apps. Most benchmarks are games-skewed.
- No ARPDAU benchmarks found for utility apps in India.

## 2. Subscriptions in India: store fees, billing rules, UPI AutoPay, price points, conversion

### Takeaway
Through Google Play, an India subscription pays the Play service fee, generally 15% for subscriptions (general knowledge, unverified here). The fee drops by 4 percentage points if the user picks an alternative biller under user choice billing (UCB), so an alternative biller saves little after its own payment-processing costs. Apple's Small Business Program gives 15%. UPI AutoPay works inside Play Billing, and recurring charges under ₹15,000 need no re-authentication. Indian willingness to pay for subscriptions is low, but rising in OTT. Realistic family-plan prices are in the ₹99-₹999 per year range (inference).

### Cited Findings
**Google Play fees and user choice billing**
- Since 26 April 2023, after the CCI's October 2022 order, Google offers user choice billing to all developers in India. When a user chooses an alternative billing system, the developer's service fee drops by 4%. Alternative billing covers both in-app purchases and subscriptions — [Google Play Console Help 13306652](https://support.google.com/googleplay/android-developer/answer/13306652); [Inc42](https://inc42.com/buzz/following-cci-order-google-extends-user-choice-billing-indian-devs); [Google India blog](https://blog.google/intl/en-in/products/platforms/sustaining-google-play-as-a-valuable-partner-to-indias-app-ecosystem/)
- Subscriptions under the earlier alternative-billing setup had to migrate to the ExternalTransactions API by 13 March 2024 — [Google Play Console Help 13306652](https://support.google.com/googleplay/android-developer/answer/13306652)
- Developers reported effective UCB fees of 11% to 26%. The CCI called the choice "illusory" in March 2024 — [TechCrunch (2023)](https://techcrunch.com/2023/05/17/google-pushes-ahead-with-in-app-billing-policy-in-india-insists-watchdog-compliance); [The Register (Mar 2024)](https://www.theregister.com/2024/03/20/india_google_pay_antitrust_probe/)
- Google says only about 3% of Indian developers sell digital goods and so pay a service fee — [Google India blog](https://blog.google/intl/en-in/products/platforms/upholding-a-fair-and-equitable-experience-for-indias-thriving-digital-ecosystem/)

**Apple**
- The App Store Small Business Program charges 15% commission for developers earning up to $1M a year, counting associated accounts toward the threshold. Auto-renewing subscriptions drop to 15% after one year for developers not in the program — [Apple Developer: Small Business Program](https://developer.apple.com/app-store/small-business-program/); [Apple Newsroom India (2020)](https://www.apple.com/in/newsroom/2020/11/apple-announces-app-store-small-business-program/)
- Apple says 94% of App Store billings and sales in India went to developers with no commission paid to Apple (April 2025) — [Apple Newsroom India (2025)](https://www.apple.com/in/newsroom/2025/04/app-store-ecosystem-in-india-facilitated-rs-44447-crore-in-billings-and-sales); [MacMagazine summary](https://macmagazine.com.br/post/2025/04/28/94-do-faturamento-da-app-store-na-india-vai-para-desenvolvedores/)

**UPI AutoPay and RBI e-mandate**
- Google Play supports UPI AutoPay for subscriptions in India — [Google India blog](https://blog.google/intl/en-in/products/platforms/now-pay-for-subscriptions-via-upi-on-google-play/); [Inc42](https://inc42.com/?p=368038); [GSMArena](https://m.gsmarena.com/google_play_in_india_gets_upi_autopay_option_for_subscriptionbased_payments-news-56538.php)
- For UPI recurring mandates up to ₹15,000, the PIN is needed only at first authorization; above that, the PIN is needed at each debit — [Google Pay India Help](https://support.google.com/pay/india/answer/10840624?hl=en)
- The RBI limit of ₹15,000 per auto-debit applies across payment methods, including cards. Mutual funds, insurance and credit-card bills get up to ₹1 lakh (RBI circular, 14 Dec 2023) — [FastSpring docs](https://developer.fastspring.com/docs/unified-payments-interface-upi-autopay); [Cashfree](https://www.cashfree.com/en/upi-autopay/); [Razorpay](https://razorpay.com/blog/?p=26576)
- RevenueCat has an engineering note on Google Play's India subscription rules (not fetched) — [RevenueCat blog](https://www.revenuecat.com/blog/engineering/indias-new-subscription-rules)
- Card-based auto-renewal in India has historically failed often under the RBI e-mandate rules, for example TradingView's support note on mobile subscription problems in India — [TradingView support](https://www.tradingview.com/support/solutions/43000686440-problems-with-mobile-subscriptions-in-india/)

**Willingness to pay, conversion and price points**
- RevenueCat SOSA 2025 (75,000+ apps, global): median download-to-trial conversion is 9.8% for high-priced apps vs 4.3% for low-priced apps. Lower-priced apps retain better. p90 apps reach a 20.3% trial-start rate vs a 6.2% median — [RevenueCat SOSA 2025](https://www.revenuecat.com/state-of-subscription-apps-2025); [2026 edition](https://www.revenuecat.com/state-of-subscription-apps-2026/). The India breakdown could not be fetched.
- Adapty's 2026 report lists India's average weekly subscription price at $5.62, among the lowest countries shown. This figure seems high for India and may be skewed by app mix; treat it with caution — [Adapty State of In-App Subscriptions 2026](https://adapty.io/state-of-in-app-subscriptions/)
- Indian consumers have a "deep-rooted pay-as-you-go culture" and distrust recurring charges — [Razorpay Rize](https://rizevault.razorpay.com/p/the-psychology-of-subscriptions-in)
- Indian apps get high downloads but monetize poorly; users prefer free apps with ads, and willingness to pay is growing mainly in OTT and gaming (2022) — [Business Standard](https://business-standard.com/article/companies/despite-high-downloads-mobile-apps-struggle-to-make-money-in-india-122020601086_1.html)
- The Hindu saw more than a 65% increase in subscriber conversion after adding Play subscription plans with UPI — [Google Play case study](https://play.google.com/console/about/thehindu-casestudy/)
- About 1 in 7 Indian online news users is willing to pay. Barriers include choice overload, budget, and rigid payment and cancellation — [Google/Kantar study](https://services.google.com/fh/files/misc/the_indian_news_consumer_willingness_to_pay_and_key_drivers.pdf)
- Spotify India's subscription revenue grew 89%, helped by its first major price increase and tiered plans (2025 financials, secondary report) — [Digital Music News (May 2026)](https://www.digitalmusicnews.com/2026/05/05/spotify-india-reveals-surprising-premium-subscriber-gains/)

### Inferences
- Net revenue: at ₹499 per year through Play, the developer receives about ₹424 before GST (Play collects and remits GST on in-app sales in India, general knowledge, unverified here), or about ₹360 after 18% GST. A web checkout via Razorpay or Cashfree with UPI AutoPay avoids the store fee but pays about 2% in payment-gateway fees. Google's policy on steering users to web checkout must be checked.
- Annual plans fit India better than monthly ones: one payment, no re-authorization, and they suit a low-frequency app. UPI AutoPay makes a monthly ₹49-99 plan workable too.
- Family-plan precedents (Spotify Family, YouTube Premium Family, Google One sharing) teach Indian users that "one payer, many members" is normal. That matches the "one person pays for the tree" model. Current prices were not verified.
- Freemium conversion in India is likely low single digits or under 1% of MAU (inference, consistent with the low-WTP evidence). The trigger should be clear: cloud hosting beyond N members, photo storage, collaborative editing, removing ads.

### Gaps
- The current Google Play subscription service fee (believed to be 15% from the first dollar since 2022) could not be confirmed from Google's page in this session.
- No outcome found of a 2025-2026 CCI final order on Play billing. Apple's India alternative-billing status is also unknown.
- No India-specific freemium conversion rate or RevenueCat India data was retrievable.
- Spotify Family, YouTube Premium Family and Google One India prices were not verified.
- No family-tree-app subscription prices in India were found; this belongs to competitor research.

## 3. Engagement and retention benchmarks for low-frequency apps

### Takeaway
Typical mobile retention is about 25% on day 1, 7-13% on day 7 and 4-8% on day 30, and India Android is at the low end. A family-tree app will look like a utility that people come back to only on events: invites, a new birth, festivals, editing sessions. That limits ad inventory and makes the first collaborative "aha" moment, inviting relatives, the key retention lever.

### Cited Findings
- AppsFlyer India Shopping apps: Android day-30 retention about 4% across Q2-Q4 2025, then a 41% drop over the next two quarters. Day-1 retention fell 8% and day-7 fell 16% over the same period — [CXOToday on AppsFlyer](https://cxotoday.com/others/appsflyer-report-india-shopping-app-installs-surge-85-but-day-30-retention-drops-41/)
- Adjust: iOS 27% on day 1, 14% on day 7, 8% on day 30; Android 6% on day 30 (year not stated) — [Adjust blog](https://www.adjust.com/blog/what-makes-a-good-retention-rate/)
- Global all-category medians: about 25% on day 1, 8% on day 7, 4% on day 30 (secondary) — [UXCam](https://uxcam.com/blog/mobile-app-retention-benchmarks/); Android day-30 figures as low as 2.82% — [Pushwoosh](https://www.pushwoosh.com/blog/increase-user-retention-rate.md)
- AppsFlyer 2025 retention report (11,000 apps, 10.6B installs): day-1 and day-3 retention fell 4% and 2% year on year — [AppsFlyer 2025 retention benchmarks](https://appsflyer.com/?p=453529)

### Inferences
- With India Android at about 4% day-30 for a high-frequency category like shopping, a family-tree app may see day-30 retention of 3-8%, and a DAU/MAU ratio perhaps around 5-10% (assumption). Revenue models should use MAU-based ad estimates, not DAU-based ones.
- Retention is likely to come from network effects: each invited relative is a new user, and family WhatsApp groups are the distribution channel. Push notifications for "X added a photo" or "birthday today" add re-engagement inventory.

### Gaps
- No retention benchmarks found specifically for family, genealogy or utility apps in India.
- No DAU/MAU data found for genealogy apps.

## 4. Legal: DPDP Act 2023 and DPDP Rules 2025, children, third parties, localization

### Takeaway
The DPDP Rules were notified on 13/14 November 2025, with obligations phased in: consent managers from 13 November 2026, and most data-fiduciary duties, including verifiable parental consent, security and erasure, from 13 May 2027. Under Section 9, children's data (under 18) needs verifiable parental consent, and tracking, behavioural monitoring and targeted ads aimed at children are banned outright, even with consent. Penalties go up to ₹200 crore for child-data breaches and ₹250 crore for security failures. Cross-border transfer is allowed by default under a negative list, so there is no general localization requirement.

### Cited Findings
- The DPDP Rules 2025 were notified in November 2025 and phase in over about 18 months — [PIB official document](https://static.pib.gov.in/WriteReadData/specificdocs/documents/2025/nov/doc20251117695301.pdf); [YourStory](https://yourstory.com/2025/11/digital-personal-data-protection-dpdp-rules-2025-rollout-over-18-months); [LiveLaw](https://www.livelaw.in/amp/top-stories/digital-personal-data-protection-rules-2025-notified-309928)
- Phases: Rules 1, 2 and 17-21 take effect immediately. Rule 4 (consent managers) takes effect 13 November 2026. Rules 3, 5-16, 22 and 23, covering notice, security, breach, retention, children and Significant Data Fiduciaries, take effect 13 May 2027. Sources disagree on whether notification was 13 or 14 November 2025 — [Taxmann](https://www.taxmann.com/post/blog/analysis-indias-dpdp-act-and-rules/); [Delhi Govt annexure](https://it.delhi.gov.in/sites/default/files/IT/generic_multiple_files/annexure-i.pdf); [Legal500 / Saga Legal](https://www.legal500.com/firms/237811-saga-legal/c-india/news-and-developments/the-privacy-timer-starts-now-analysing-the-dpdp-rules-and-its-18-month-countdown)
- Until May 2027, the IT Act section 43A regime continues to apply — [Chambers](https://chambers.com/articles/s-r-data-india-s-digital-personal-data-protection-regime-takes-effect)
- Rule 10 sets out verifiable parental consent mechanisms, including DigiLocker tokens, document verification or consent managers. A child clicking "accept" is not enough — [Taxmann](https://www.taxmann.com/post/blog/childrens-data-verifiable-parental-consent-dpdp); [KS&K](https://ksandk.com/data-protection-and-data-privacy/childrens-data-protection-under-indias-dpdp-rules/)
- Section 9(3) prohibits tracking, behavioural monitoring and targeted advertising directed at children. This is a statutory ban that parental consent cannot cure. Narrow, purpose-bound exemptions exist (for example healthcare and education) — [Bar & Bench](https://www.barandbench.com/law-firms/view-point/childs-personal-data-and-privacy-analysing-the-draft-dpdp-rules-2025); [ELP Law (Dec 2025)](https://elplaw.in/wp-content/uploads/2025/12/Processing-of-childrens-personal-data-under-the-DPDP-Act-what-does-it-means-for-businesses.pdf); [Mondaq](https://www.mondaq.com/data-privacy-compliance-for-apps-and-websites-used-by-children-in-india/1834762)
- Critics question how well age verification and parental consent will work in practice — [ORF](https://www.orfonline.org/expert-speak/dpdp-rules-and-the-future-of-child-data-safety); [Tech Policy Press](https://techpolicy.press/parental-consent-is-a-conundrum-for-online-child-safety)
- Penalties (Schedule): up to ₹250 crore for failing to keep reasonable security safeguards (s.8(5)); up to ₹200 crore for breach-notification failures (s.8(6)) and for breaching child-data obligations (s.9) — [DPDPA.com Schedule](https://dpdpa.com/theschedule.html); [Act text, India Code](https://www.indiacode.nic.in/bitstream/123456789/22037/2/a2023-22.pdf)
- Cross-border transfer (s.16) is permitted unless the government notifies a restricted country or specific dataset (negative list). There is no general localization mandate, although Significant Data Fiduciaries may face restrictions under the Rules — [Nishith Desai](https://nishithdesai.com/research-and-articles/hotline/legal-update/indias-new-data-protection-regime-one-step-closer-draft-compliance-rules-issued-15226); [TrustArc](https://trustarc.com/resource/indias-digital-personal-data-protection-act-dpdpa/)
- Consent managers are registered entities through which data principals give, manage and withdraw consent (Rule 4, effective November 2026) — [Taxmann](https://www.taxmann.com/post/blog/analysis-indias-dpdp-act-and-rules/)

### Inferences
- Third-party data: in a family tree, users enter data about living relatives who are not users, including minors. Under DPDP, each such relative is a data principal. The app (as data fiduciary) needs a lawful basis. Consent is the main basis under DPDP, and "legitimate uses" (s.7) are narrow and probably do not cover this. The Act exempts processing "for any personal or domestic purpose" (s.3(c)(ii), general knowledge from the Act, unverified here). That likely covers the individual user but not the platform operator. Practical design: notice and claim/remove flows for living people, an option to hide living people by default, a way for relatives to request erasure, and limited fields for living minors.
- Minors in the tree: entering a child's name and birthdate is processing a child's personal data. Verifiable parental consent may be needed for minors' records, or where a user is under 18. Approaches: let only a parent or guardian (verified adult) add or claim a minor's node, or store minimal data. Users under 18 should probably not be able to sign up without a parental-consent flow.
- Ads: because Section 9(3) bans targeted ads aimed at children, the app should serve only NPA everywhere (as planned), avoid ad SDK tracking for any user who could be a minor, and probably serve no ads when a minor is signed in.
- Timeline: there is a window until 13 May 2027 to build consent, notice, erasure and breach processes. A launch in 2027 should be compliant from day one.
- Hosting on Cloudflare outside India is legally fine under the negative-list model unless restrictions are notified. Cloudflare's regional services or jurisdiction controls could still be a trust or marketing point (not researched here).

### Gaps
- The official Rule 10 text for verifiable parental consent was not read directly. Check the exact verification methods and whether a "reasonably verify adult" approach is acceptable.
- No authoritative guidance found on genealogy, or user-entered data about non-users, under DPDP. The scope of the personal/domestic-use exemption for platforms is uncertain and needs legal advice.
- No list of notified restricted countries was found (believed to be none so far, unverified).

## 5. App store policy constraints: Play Families, account deletion, ads with minors' data

### Takeaway
If the app targets children, or a mixed audience including children, Play requires Families-certified ad SDKs, no personalized ads, and a neutral age screen. The simplest route is to set the target audience to 18+ (or 13+), so the app is not a Families app, while still serving NPA only. Both Play and Apple require in-app and web account deletion.

### Cited Findings
- Families policy: apps targeting children must use only Families self-certified ad SDKs and cannot show personalized ads. Mixed-audience apps need a neutral age screen so children get only NPA. Developers must disclose children's data collection, including by SDKs. Breaches can lead to removal or suspension — [Play Console Help 9893335](https://support.google.com/googleplay/android-developer/answer/9893335?hl=en); [Android Developers: Families](https://developer.android.com/families)
- Families policy update: anonymous chat apps cannot target children (effective 26 August 2026) — [Play Console Help 9893335](https://support.google.com/googleplay/android-developer/answer/9893335?hl=en)
- Account deletion (User Data policy): apps that let users create accounts must allow deletion requests both in-app and through a web resource. Freezing an account is not a substitute. The Data safety form must reflect this — [Play Console Help 13411745](https://support.google.com/googleplay/android-developer/answer/13411745?hl=en); [Play Console Help 10144311](https://support.google.com/googleplay/android-developer/answer/10144311)

### Inferences
- A family-tree app is aimed at adults. Declaring an 18+ (or 13+) target audience avoids the Families program while still holding children's data as content. The Data safety form must still disclose the data collected about people in the tree.
- Account deletion design: deleting a user's account should delete their personal data. Tree data they contributed about others needs a defined policy, for example transferring ownership to another tree admin or anonymizing authorship. Deleting the payer's account must not silently delete a shared family tree. Plan this into the data model now.
- Apple requires in-app account deletion too (general knowledge, App Store Review Guideline 5.1.1(v), unverified here).

### Gaps
- Apple Kids Category and App Store age-rating rules for apps holding minors' data were not researched.
- Whether Play treats an adult app that stores children's photos and data as "child-directed" was not verified. Current guidance suggests the audience test is who the app targets, not whose data it holds.

## 6. Cloudflare cost benchmarks (D1, Durable Objects, R2) per active tree

### Takeaway
At list prices, storage and compute for a typical family tree cost fractions of a US cent per month on Cloudflare. A tree of a few hundred people is about 1 MB of structured data; photos are the main storage cost at $0.015/GB-month. The fixed Workers Paid plan fee ($5/month, general knowledge) matters more than per-tree costs. Hosting cost is negligible next to even ₹99/year of revenue. The economics depend on acquisition and conversion, not infrastructure.

### Cited Findings
- Durable Objects: $0.15 per million requests and $12.50 per million GB-s of duration on paid plans. The free tier covers 100,000 requests/day and 13,000 GB-s/day. SQLite-backed DO rows read cost $0.001 per million after 50M/day free. SQL stored data has 5 GB free. The paid per-GB storage rate was not visible in results — [Cloudflare plans page](https://www.cloudflare.com/plans.md); [DO pricing docs](https://developers.cloudflare.com/durable-objects/platform/pricing)
- Storage billing for SQLite-backed DOs was enabled in January 2026 (target date 7 January 2026); compute billing was unchanged — [Cloudflare changelog (Dec 2025)](https://developers.cloudflare.com/changelog/post/2025-12-12-durable-objects-sqlite-storage-billing/); [changelog (Jan 2026)](https://developers.cloudflare.com/changelog/2026-01-07-durable-objects-sqlite-storage-billing)
- R2: Standard storage $0.015/GB-month after 10 GB-month free; Infrequent Access $0.01/GB-month. Class A operations $4.50 per million (1M free), Class B $0.36 per million (10M free). Egress is free (general knowledge, unverified here) — [Cloudflare plans page](https://www.cloudflare.com/plans.md); [Cloudflare rates](https://www.cloudflare.com/en-au/rates/)
- D1 pricing page (not retrievable this session): [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/)

### Inferences
- Example per-tree cost for an active tree with 300 people, 200 photos at about 300 KB (60 MB), 2,000 API requests/month and light DO duration:
  - R2 photos: 0.06 GB x $0.015 = about $0.0009/month
  - DO requests: 2,000 x $0.15/1M = about $0.0003/month
  - DO duration: depends on WebSocket hibernation; about 1,000 GB-s/month, or about $0.0125/month, as an upper-ish estimate if real-time sessions stay open
  - SQLite storage: about 1 MB, negligible (assuming roughly $0.20/GB-month, general knowledge, unverified)
  - Total: about $0.002-0.015 per active tree per month, or about ₹0.2-1.3 per month
- Compared with revenue: a ₹499/year subscription gives about ₹30 per month net after store fee and GST. Ads might bring ₹0.5-3 per MAU per month. Hosting is about 1-5% of subscription revenue and similar in size to ad revenue per free user. Free-tier cloud limits (members, photos, real-time editing) keep free-user costs below ad revenue.
- The main cost risk is photo and video storage growth and DO duration if WebSockets are not hibernated. Cap media on the free tier and use the hibernation API.

### Gaps
- D1 rates and the SQLite-in-DO paid per-GB storage rate were not confirmed this session. Check the live pages.
- No real-world per-tenant cost case studies on Cloudflare were found.
