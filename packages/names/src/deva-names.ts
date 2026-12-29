/**
 * Names typed in English letters as people write them ("Kulkarni", "Shrikant"), in Devanagari
 * with Marathi spelling: common names from a list, the rest by rules. English spelling does not
 * say whether an "a" is अ or आ, or a "t" त or ट, so an unusual name can come out wrong; a name
 * the family wrote in Devanagari itself is always used instead (resolve.ts).
 */
const LIST = `
aba:आबा abhay:अभय abhijeet:अभिजीत abhijit:अभिजित abhinav:अभिनव abhishek:अभिषेक achyut:अच्युत adhikari:अधिकारी adinath:आदिनाथ aditi:अदिती aditya:आदित्य
agarkar:आगरकर agashe:आगाशे agrawal:अग्रवाल aishwarya:ऐश्वर्या ajay:अजय ajinkya:अजिंक्य ajit:अजित akash:आकाश akhil:अखिल akshata:अक्षता akshay:अक्षय akshaya:अक्षया
alka:अलका alok:आलोक amar:अमर amey:अमेय ameya:अमेय amit:अमित amita:अमिता amol:अमोल amruta:अमृता amrita:अमृता amrut:अमृत anagha:अनघा anand:आनंद ananda:आनंदा anandi:आनंदी anant:अनंत ananta:अनंता ananya:अनन्या
aniket:अनिकेत anil:अनिल anita:अनिता aniruddha:अनिरुद्ध anish:अनिश anjali:अंजली anjana:अंजना anju:अंजू ankita:अंकिता ankur:अंकुर ankush:अंकुश anna:अण्णा annapurna:अन्नपूर्णा anuja:अनुजा anup:अनुप anupama:अनुपमा anuradha:अनुराधा anushka:अनुष्का anusuya:अनुसूया anusaya:अनुसया
aparna:अपर्णा apte:आपटे apurva:अपूर्व archana:अर्चना arjun:अर्जुन arnav:अर्णव arti:आरती aarti:आरती arati:आरती arun:अरुण aruna:अरुणा arundhati:अरुंधती arvind:अरविंद arya:आर्या aarya:आर्या aryan:आर्यन asha:आशा aasha:आशा ashalata:आशालता ashok:अशोक ashish:आशिष ashutosh:आशुतोष ashwini:अश्विनी ashvini:अश्विनी ashwin:अश्विन asmita:अस्मिता atharva:अथर्व athavale:आठवले atre:अत्रे atul:अतुल avani:अवनी avantika:अवंतिका avinash:अविनाश ayush:आयुष aai:आई ajoba:आजोबा aaji:आजी aji:आजी abhyankar:अभ्यंकर acharya:आचार्य agnihotri:अग्निहोत्री ambekar:आंबेकर ambedkar:आंबेडकर amte:आमटे ashwath:अश्वत्थ
baba:बाबा babu:बाबू babasaheb:बाबासाहेब bai:बाई bakul:बकुळ bal:बाळ bala:बाळा balaji:बालाजी balasaheb:बाळासाहेब balkrishna:बाळकृष्ण balakrishna:बाळकृष्ण bapat:बापट bapu:बापू bapusaheb:बापूसाहेब barve:बर्वे bedekar:बेडेकर bendre:बेंद्रे bhagat:भगत bhagwat:भागवत bhagvat:भागवत bhagwan:भगवान bhagyashree:भाग्यश्री bhagyashri:भाग्यश्री bhagirathi:भागीरथी bhakti:भक्ती bhalchandra:भालचंद्र bhalerao:भालेराव bhandari:भंडारी bhanu:भानू bharat:भरत bharati:भारती bharti:भारती bhargavi:भार्गवी bhaskar:भास्कर bhat:भट bhatt:भट्ट bhate:भाटे bhatkhande:भातखंडे bhau:भाऊ bhausaheb:भाऊसाहेब bhave:भावे bhavna:भावना bhavana:भावना bhide:भिडे bhimrao:भीमराव bhima:भीमा bhonsle:भोसले bhosale:भोसले bhosle:भोसले bhushan:भूषण bokil:बोकील borkar:बोरकर brahme:ब्रह्मे burse:बुर्से
chaitanya:चैतन्य chaitra:चैत्रा chaitrali:चैत्राली chandan:चंदन chandra:चंद्र chandrakala:चंद्रकला chandrakant:चंद्रकांत chandrashekhar:चंद्रशेखर chandrabhaga:चंद्रभागा charu:चारू charulata:चारुलता chaudhari:चौधरी chaudhary:चौधरी choudhari:चौधरी chaudhri:चौधरी chavan:चव्हाण chhaya:छाया chaya:छाया chinmay:चिन्मय chintaman:चिंतामण chintamani:चिंतामणी chiplunkar:चिपळूणकर chiranjeev:चिरंजीव chitale:चितळे chitnis:चिटणीस chitra:चित्रा chitre:चित्रे
dada:दादा dadasaheb:दादासाहेब dagadu:दगडू dalvi:दळवी damle:दामले damodar:दामोदर dandekar:दांडेकर dange:डांगे das:दास dashrath:दशरथ dasharath:दशरथ date:दाते datta:दत्ता dattatray:दत्तात्रय dattatreya:दत्तात्रेय dattatraya:दत्तात्रय daya:दया dayanand:दयानंद deepa:दीपा dipa:दीपा deepak:दीपक dipak:दीपक deepali:दीपाली dipali:दीपाली deepti:दीप्ती dipti:दीप्ती deo:देव deodhar:देवधर desai:देसाई deshmukh:देशमुख deshpande:देशपांडे dev:देव devdatta:देवदत्त devendra:देवेंद्र devi:देवी devidas:देवीदास devika:देविका devki:देवकी devaki:देवकी devyani:देवयानी dhananjay:धनंजय dhanashree:धनश्री dhanashri:धनश्री dhanraj:धनराज dharma:धर्मा dhiraj:धीरज dhondo:धोंडो dhondu:धोंडू dhruv:ध्रुव dhruva:ध्रुव digambar:दिगंबर dighe:दिघे dikshit:दीक्षित dixit:दीक्षित dilip:दिलीप dinesh:दिनेश dinkar:दिनकर divakar:दिवाकर diwakar:दिवाकर divya:दिव्या diya:दिया dnyandev:ज्ञानदेव dnyaneshwar:ज्ञानेश्वर dnyaneshwari:ज्ञानेश्वरी doctor:डॉक्टर dongre:डोंगरे durga:दुर्गा durgabai:दुर्गाबाई dwarka:द्वारका dwarkanath:द्वारकानाथ dhere:ढेरे dhawale:ढवळे
eknath:एकनाथ ekta:एकता esha:ईशा
gadgil:गाडगीळ gadkari:गडकरी gadre:गद्रे gaikwad:गायकवाड gajanan:गजानन ganesh:गणेश ganpat:गणपत ganpati:गणपती ganga:गंगा gangadhar:गंगाधर gangubai:गंगूबाई gargi:गार्गी gauri:गौरी gouri:गौरी gaurav:गौरव gautam:गौतम gautami:गौतमी gavaskar:गावसकर gayatri:गायत्री geeta:गीता gita:गीता geetanjali:गीतांजली gharpure:घारपुरे ghate:घाटे ghanekar:घाणेकर ghanashyam:घनश्याम girija:गिरिजा girish:गिरीश godavari:गोदावरी godbole:गोडबोले godse:गोडसे gogate:गोगटे gokhale:गोखले gole:गोळे gondhalekar:गोंधळेकर gopal:गोपाळ gopinath:गोपीनाथ gore:गोरे gosavi:गोसावी govind:गोविंद govinda:गोविंदा gulab:गुलाब gulabrao:गुलाबराव gupta:गुप्ता gupte:गुप्ते guru:गुरू gurunath:गुरुनाथ ganu:गणू
hari:हरी haribhau:हरिभाऊ harish:हरीश harsh:हर्ष harsha:हर्षा harshad:हर्षद harshada:हर्षदा harshal:हर्षल harshala:हर्षला hema:हेमा hemant:हेमंत hemlata:हेमलता hemalata:हेमलता hemangi:हेमांगी hira:हिरा hirabai:हिराबाई hrishikesh:हृषीकेश hrushikesh:हृषीकेश rushikesh:हृषीकेश
ila:इला indira:इंदिरा indrajit:इंद्रजित indrayani:इंद्रायणी indu:इंदू indumati:इंदुमती inamdar:इनामदार ira:इरा isha:ईशा ishaan:ईशान ishan:ईशान ishwar:ईश्वर ishwari:ईश्वरी
jadhav:जाधव jagannath:जगन्नाथ jagdish:जगदीश jagruti:जागृती jahnavi:जान्हवी janhavi:जान्हवी jai:जाई jaidev:जयदेव janaki:जानकी janki:जानकी janardan:जनार्दन jay:जय jaya:जया jayant:जयंत jayanta:जयंता jayanti:जयंती jayashree:जयश्री jayashri:जयश्री jayshree:जयश्री jayshri:जयश्री jayendra:जयेंद्र jayesh:जयेश jaywant:जयवंत jayram:जयराम jitendra:जितेंद्र jog:जोग joglekar:जोगळेकर joshi:जोशी jui:जुई juili:जुईली jyoti:ज्योती jyotsna:ज्योत्स्ना
kadam:कदम kailas:कैलास kaka:काका kaku:काकू kaki:काकी kala:कला kalavati:कलावती kale:काळे kalidas:कालिदास kalpana:कल्पना kalyani:कल्याणी kamal:कमल kamala:कमला kamalakar:कमलाकर kamat:कामत kamini:कामिनी kamble:कांबळे kamla:कमला kanade:कानडे kane:काणे kanetkar:कानेटकर kanitkar:कानिटकर kapil:कपिल karan:करण karandikar:करंदीकर karnik:कर्णिक karmarkar:करमरकर karve:कर्वे kartik:कार्तिक kartiki:कार्तिकी karuna:करुणा kashi:काशी kashibai:काशीबाई kashinath:काशिनाथ kaustubh:कौस्तुभ kaushik:कौशिक kaushalya:कौसल्या kausalya:कौसल्या kaveri:कावेरी kavita:कविता kavya:काव्या kedar:केदार kelkar:केळकर ketaki:केतकी ketan:केतन keshav:केशव keshavrao:केशवराव ketkar:केतकर kesar:केसर khadilkar:खाडिलकर khandekar:खांडेकर khanolkar:खानोलकर khanvilkar:खानविलकर khare:खरे khedkar:खेडकर kher:खेर khot:खोत kiran:किरण kirloskar:किर्लोस्कर kirti:कीर्ती kishor:किशोर kishore:किशोर kishori:किशोरी kolhatkar:कोल्हटकर komal:कोमल kothari:कोठारी krishna:कृष्णा krishnaji:कृष्णाजी krishnabai:कृष्णाबाई krushna:कृष्णा kriti:कृती krutika:कृतिका kritika:कृत्तिका ksheersagar:क्षीरसागर kshirsagar:क्षीरसागर kshitij:क्षितिज kshama:क्षमा kulkarni:कुलकर्णी kulkarnee:कुलकर्णी kulkarani:कुलकर्णी kumar:कुमार kumud:कुमुद kumudini:कुमुदिनी kunal:कुणाल kunda:कुंदा kundan:कुंदन kusum:कुसुम
lad:लाड lalita:ललिता lalit:ललित lalitha:ललिता lakshman:लक्ष्मण laxman:लक्ष्मण lakshmi:लक्ष्मी laxmi:लक्ष्मी lakshmibai:लक्ष्मीबाई laxmibai:लक्ष्मीबाई laxmikant:लक्ष्मीकांत lata:लता latika:लतिका leela:लीला lila:लीला leelavati:लीलावती lilavati:लीलावती leena:लीना lina:लीना limaye:लिमये lokhande:लोखंडे lonkar:लोणकर
madan:मदन madhav:माधव madhavi:माधवी madhavrao:माधवराव madhu:मधू madhukar:मधुकर madhura:मधुरा madhuri:माधुरी madhusudan:मधुसूदन madhumati:मधुमती mahadev:महादेव mahadeo:महादेव mahajan:महाजन mahendra:महेंद्र mahesh:महेश mai:माई malati:मालती malini:मालिनी malhar:मल्हार mama:मामा mami:मामी manda:मंदा mandakini:मंदाकिनी mandar:मंदार mane:माने mangal:मंगल mangala:मंगला mangesh:मंगेश mangeshkar:मंगेशकर manik:माणिक manish:मनीष manisha:मनीषा manjiri:मंजिरी manjiree:मंजिरी manjusha:मंजुषा manju:मंजू manohar:मनोहर manoj:मनोज manorama:मनोरमा marathe:मराठे martand:मार्तंड maruti:मारुती mavshi:मावशी mayur:मयूर mayuri:मयुरी mayuresh:मयुरेश medha:मेधा meena:मीना mina:मीना meenal:मीनल minal:मीनल meenakshi:मीनाक्षी minakshi:मीनाक्षी meera:मीरा mira:मीरा megha:मेघा meghana:मेघना meghna:मेघना mehendale:मेहेंदळे milind:मिलिंद mithila:मिथिला moghe:मोघे mohan:मोहन mohini:मोहिनी mohit:मोहित moreshwar:मोरेश्वर more:मोरे moro:मोरो mridula:मृदुला mrudula:मृदुला mrunal:मृणाल mrinal:मृणाल mrunalini:मृणालिनी mrunmayee:मृण्मयी mugdha:मुग्धा mukta:मुक्ता muktabai:मुक्ताबाई mukul:मुकुल mukund:मुकुंद mukunda:मुकुंदा mulay:मुळे mule:मुळे mulye:मुळ्ये murlidhar:मुरलीधर muralidhar:मुरलीधर
nadkarni:नाडकर्णी naik:नाईक nayak:नायक nalini:नलिनी namdeo:नामदेव namdev:नामदेव namita:नमिता namrata:नम्रता nana:नाना nanda:नंदा nandan:नंदन nandini:नंदिनी nandu:नंदू nandkumar:नंदकुमार narayan:नारायण narayanrao:नारायणराव narendra:नरेंद्र naresh:नरेश narhari:नरहरी narsinh:नरसिंह narsimha:नरसिंह narmada:नर्मदा natu:नातू navin:नवीन naveen:नवीन neela:नीला nila:नीला neelam:नीलम nilam:नीलम neelima:नीलिमा nilima:नीलिमा neeta:नीता nita:नीता neena:नीना neha:नेहा nene:नेने netra:नेत्रा nikhil:निखिल nikita:निकिता nilesh:नीलेश neelesh:नीलेश nimish:निमिष ninad:निनाद niranjan:निरंजन nirmala:निर्मला nisha:निशा nishant:निशांत nishikant:निशिकांत nitin:नितीन niteen:नितीन nitya:नित्या nivedita:निवेदिता
oak:ओक ojas:ओजस om:ॐ omkar:ओंकार onkar:ओंकार
padma:पद्मा padmaja:पद्मजा padmini:पद्मिनी padmavati:पद्मावती pai:पै pallavi:पल्लवी pande:पांडे pandey:पांडे pandharinath:पंढरीनाथ pandit:पंडित pandurang:पांडुरंग pankaj:पंकज panse:पानसे parab:परब paradkar:पराडकर parag:पराग paranjape:परांजपे paranjpe:परांजपे parshuram:परशुराम parashuram:परशुराम parth:पार्थ parvati:पार्वती patil:पाटील patel:पटेल pathak:पाठक patki:पत्की patwardhan:पटवर्धन patwari:पटवारी pawar:पवार pendse:पेंडसे pethe:पेठे phadke:फडके phadnis:फडणीस fadnavis:फडणवीस pingale:पिंगळे pingle:पिंगळे pitale:पितळे pooja:पूजा puja:पूजा poonam:पूनम poornima:पौर्णिमा purnima:पौर्णिमा potdar:पोतदार prabha:प्रभा prabhakar:प्रभाकर prabhavati:प्रभावती prabhu:प्रभू prabodh:प्रबोध prachi:प्राची pradeep:प्रदीप pradip:प्रदीप pradnya:प्रज्ञा pradhan:प्रधान prafulla:प्रफुल्ल prajakta:प्राजक्ता prakash:प्रकाश pralhad:प्रल्हाद prahlad:प्रल्हाद pramila:प्रमिला pramod:प्रमोद pranali:प्रणाली pranav:प्रणव pranita:प्रणिता pranjal:प्रांजल prasad:प्रसाद prasanna:प्रसन्न prashant:प्रशांत pratap:प्रताप pratibha:प्रतिभा pratik:प्रतीक prateek:प्रतीक pratiksha:प्रतीक्षा pratima:प्रतिमा praveen:प्रवीण pravin:प्रवीण pravina:प्रवीणा prem:प्रेम prema:प्रेमा prerana:प्रेरणा prerna:प्रेरणा prithviraj:पृथ्वीराज priti:प्रीती preeti:प्रीती priya:प्रिया priyanka:प्रियांका pundalik:पुंडलिक puranik:पुराणिक purandare:पुरंदरे purohit:पुरोहित purushottam:पुरुषोत्तम purva:पूर्वा pushkar:पुष्कर pushpa:पुष्पा pushpalata:पुष्पलता
radha:राधा radhabai:राधाबाई radhakrishna:राधाकृष्ण radhika:राधिका raghav:राघव raghunath:रघुनाथ raghu:रघू rahul:राहुल raj:राज raja:राजा rajabhau:राजाभाऊ rajan:राजन rajani:रजनी rajaram:राजाराम rajashree:राजश्री rajashri:राजश्री rajshree:राजश्री rajendra:राजेंद्र rajesh:राजेश rajeshwari:राजेश्वरी rajiv:राजीव rajeev:राजीव raju:राजू rakesh:राकेश rama:रमा ramabai:रमाबाई ram:राम ramakant:रमाकांत ramchandra:रामचंद्र ramdas:रामदास rameshwar:रामेश्वर ramesh:रमेश ramkrishna:रामकृष्ण rana:राणा ranade:रानडे rane:राणे rangnath:रंगनाथ ranganath:रंगनाथ ranjana:रंजना ranjit:रणजित rao:राव raosaheb:रावसाहेब rashmi:रश्मी rasika:रसिका ratan:रतन ratnakar:रत्नाकर ratna:रत्ना ratnaprabha:रत्नप्रभा raut:राऊत ravi:रवी ravikant:रविकांत ravikiran:रविकिरण ravindra:रवींद्र rege:रेगे rekha:रेखा renu:रेणू renuka:रेणुका reshma:रेशमा reva:रेवा revati:रेवती riddhi:रिद्धी rishi:ऋषी risbud:रिसबूड ritesh:रितेश riya:रिया rohan:रोहन rohini:रोहिणी rohit:रोहित roshan:रोशन rucha:ऋचा ruchi:रुची rukmini:रुक्मिणी rupa:रूपा rupali:रुपाली rutuja:ऋतुजा rutvik:ऋत्विक
sachin:सचिन sadashiv:सदाशिव sadhana:साधना sagar:सागर sahasrabuddhe:सहस्रबुद्धे sahil:साहिल sai:सई saket:साकेत sakharam:सखाराम sakshi:साक्षी salil:सलील salvi:साळवी samant:सामंत samarth:समर्थ sameer:समीर samir:समीर samidha:समिधा sampada:संपदा sanat:सनत sandeep:संदीप sandip:संदीप sandhya:संध्या sane:साने sangeeta:संगीता sangita:संगीता sanika:सानिका sanjay:संजय sanjeev:संजीव sanjiv:संजीव sanjeevani:संजीवनी sanjivani:संजीवनी sanket:संकेत sant:संत santosh:संतोष sanyukta:संयुक्ता sapna:सपना sapre:सप्रे sarala:सरला sarang:सारंग sarika:सारिका saraswati:सरस्वती sarita:सरिता saroj:सरोज sarojini:सरोजिनी sarpotdar:सरपोतदार sathe:साठे satish:सतीश satya:सत्या satyajit:सत्यजित satyabhama:सत्यभामा satyawan:सत्यवान saurabh:सौरभ savita:सविता savitri:सावित्री savitribai:सावित्रीबाई sawant:सावंत savant:सावंत savarkar:सावरकर sawarkar:सावरकर sayali:सायली sayli:सायली seema:सीमा sima:सीमा seeta:सीता sita:सीता sitabai:सीताबाई sitaram:सीताराम shah:शहा shaila:शैला shailaja:शैलजा shailesh:शैलेश shaku:शकू shakuntala:शकुंतला shaila:शैला shalini:शालिनी shamala:शामला sham:शाम shyam:श्याम shama:शमा shankar:शंकर shankarrao:शंकरराव shanta:शांता shantabai:शांताबाई shantaram:शांताराम shantanu:शंतनू shanti:शांती sharad:शरद sharada:शारदा sharda:शारदा sharma:शर्मा sharmila:शर्मिला sharvari:शर्वरी sharvil:शर्विल shashank:शशांक shashi:शशी shashikala:शशिकला shashikant:शशिकांत sheetal:शीतल shital:शीतल shekhar:शेखर shende:शेंडे shete:शेटे shevade:शेवडे shilpa:शिल्पा shinde:शिंदे shirish:शिरीष shiva:शिवा shivaji:शिवाजी shivram:शिवराम shobha:शोभा shobhana:शोभना shraddha:श्रद्धा shravan:श्रावण shravani:श्रावणी shree:श्री shri:श्री shreedhar:श्रीधर shridhar:श्रीधर shreekant:श्रीकांत shrikant:श्रीकांत shrikrishna:श्रीकृष्ण shrinivas:श्रीनिवास shriniwas:श्रीनिवास shripad:श्रीपाद shriram:श्रीराम shrirang:श्रीरंग shreya:श्रेया shreyas:श्रेयस shruti:श्रुती shrutika:श्रुतिका shubha:शुभा shubham:शुभम shubhada:शुभदा shubhangi:शुभांगी shweta:श्वेता siddhi:सिद्धी siddharth:सिद्धार्थ siddhesh:सिद्धेश siddheshwar:सिद्धेश्वर sindhu:सिंधू smita:स्मिता smruti:स्मृती smriti:स्मृती sneha:स्नेहा snehal:स्नेहल snehalata:स्नेहलता sohoni:सोहोनी soham:सोहम soman:सोमण sonali:सोनाली sonal:सोनल soniya:सोनिया spruha:स्पृहा subhash:सुभाष subhadra:सुभद्रा sucheta:सुचेता suchitra:सुचित्रा sudha:सुधा sudhakar:सुधाकर sudhir:सुधीर sudhira:सुधीरा suhas:सुहास suhasini:सुहासिनी sujata:सुजाता sujay:सुजय sujit:सुजित sukhada:सुखदा sulabha:सुलभा sulochana:सुलोचना suman:सुमन sumati:सुमती sumant:सुमंत sumedh:सुमेध sumedha:सुमेधा sumit:सुमित sunanda:सुनंदा sundar:सुंदर sunetra:सुनेत्रा sunil:सुनील suneel:सुनील sunita:सुनीता suneeta:सुनीता suparna:सुपर्णा supriya:सुप्रिया surekha:सुरेखा surendra:सुरेंद्र suresh:सुरेश surya:सूर्या suryakant:सूर्यकांत sushama:सुषमा sushma:सुषमा susheela:सुशीला sushila:सुशीला sushil:सुशील sushant:सुशांत suvarna:सुवर्णा suyash:सुयश suyog:सुयोग swanand:स्वानंद swapna:स्वप्ना swapnil:स्वप्नील swara:स्वरा swati:स्वाती swaroop:स्वरूप swarup:स्वरूप
tai:ताई tambe:तांबे tamhankar:ताम्हणकर tanaji:तानाजी tanavi:तन्वी tanmay:तन्मय tanuja:तनुजा tanvi:तन्वी tara:तारा tarabai:ताराबाई tarun:तरुण tatya:तात्या tawde:तावडे tejas:तेजस tejashree:तेजश्री tejashri:तेजश्री tejaswini:तेजस्विनी tendulkar:तेंडुलकर thakur:ठाकूर thakare:ठाकरे thackeray:ठाकरे thatte:थत्ते tilak:टिळक tipnis:टिपणीस trimbak:त्र्यंबक tryambak:त्र्यंबक tukaram:तुकाराम tulsi:तुळशी tulashi:तुळशी tushar:तुषार
uday:उदय udaya:उदया uma:उमा umesh:उमेश upadhye:उपाध्ये urmila:ऊर्मिला usha:उषा ushatai:उषाताई uttam:उत्तम uttara:उत्तरा
vaibhav:वैभव vaidehi:वैदेही vaidya:वैद्य vaijayanti:वैजयंती vaishali:वैशाली vaishnavi:वैष्णवी vaman:वामन waman:वामन vandana:वंदना vanita:वनिता varad:वरद varada:वरदा varsha:वर्षा varun:वरुण vasant:वसंत vasanti:वासंती vasanta:वसंता vasudev:वासुदेव vasudeo:वासुदेव vasudha:वसुधा vasundhara:वसुंधरा veena:वीणा vina:वीणा vedant:वेदांत vedika:वेदिका velankar:वेलणकर venu:वेणू venutai:वेणूताई vibha:विभा vibhavari:विभावरी vidya:विद्या vidula:विदुला vidyadhar:विद्याधर vihaan:विहान vihan:विहान vijay:विजय vijaya:विजया vikas:विकास vikram:विक्रम vikrant:विक्रांत vilas:विलास vimal:विमल vinay:विनय vinaya:विनया vinayak:विनायक vinita:विनिता vinod:विनोद vipul:विपुल viraj:विराज virendra:वीरेंद्र vishakha:विशाखा vishal:विशाल vishnu:विष्णू vishram:विश्राम vishwanath:विश्वनाथ vishvanath:विश्वनाथ vishwas:विश्वास vitthal:विठ्ठल vithal:विठ्ठल vithabai:विठाबाई vithoba:विठोबा vivek:विवेक vrinda:वृंदा vrunda:वृंदा vrushali:वृषाली vyas:व्यास vaze:वझे
wagh:वाघ wagle:वागळे walimbe:वाळिंबे wani:वाणी
yadav:यादव yamuna:यमुना yash:यश yashada:यशदा yashoda:यशोदा yashodhan:यशोधन yashodhara:यशोधरा yashwant:यशवंत yashvant:यशवंत yogesh:योगेश yogini:योगिनी yogita:योगिता
pune:पुणे mumbai:मुंबई nashik:नाशिक nagpur:नागपूर solapur:सोलापूर kolhapur:कोल्हापूर satara:सातारा sangli:सांगली thane:ठाणे aurangabad:औरंगाबाद ratnagiri:रत्नागिरी belgaum:बेळगाव goa:गोवा delhi:दिल्ली bengaluru:बंगळुरू bangalore:बंगळुरू hyderabad:हैदराबाद india:भारत usa:अमेरिका america:अमेरिका manasi:मानसी swarali:स्वराली nayana:नयना naina:नैना sneh:स्नेह urmi:ऊर्मी ovee:ओवी ovi:ओवी
dr:डॉ. adv:ॲड. mr:श्री. mrs:सौ. miss:कु. late:कै. unknown:अज्ञात
a:ए b:बी c:सी d:डी e:ई f:एफ g:जी h:एच i:आय j:जे k:के l:एल m:एम n:एन o:ओ p:पी q:क्यू r:आर s:एस t:टी u:यू v:व्ही w:डब्ल्यू x:एक्स y:वाय z:झेड`;

/** Endings that keep their own spelling after whatever comes before ("Chandorkar" is चांदोर + कर). */
const ENDINGS: ReadonlyArray<readonly [string, string]> = [
  ['chandra', 'चंद्र'], ['krishna', 'कृष्ण'], ['kumar', 'कुमार'], ['kumari', 'कुमारी'], ['saheb', 'साहेब'], ['prasad', 'प्रसाद'], ['shree', 'श्री'], ['shri', 'श्री'],
  ['eshwar', 'ेश्वर'], ['endra', 'ेंद्र'], ['nand', 'नंद'], ['nath', 'नाथ'], ['kant', 'कांत'], ['want', 'वंत'], ['vant', 'वंत'], ['lata', 'लता'], ['vati', 'वती'], ['wati', 'वती'],
  ['mati', 'मती'], ['wale', 'वाले'], ['wala', 'वाला'], ['wadi', 'वाडी'], ['gaon', 'गाव'], ['dhar', 'धर'], ['akar', 'ाकर'], ['rao', 'राव'], ['bai', 'बाई'], ['tai', 'ताई'], ['bhau', 'भाऊ'],
  ['das', 'दास'], ['dev', 'देव'], ['deo', 'देव'], ['raj', 'राज'], ['lal', 'लाल'], ['ram', 'राम'], ['kar', 'कर'],
];

const words: ReadonlyMap<string, string> = new Map(LIST.trim().split(/\s+/).map((x) => x.split(':') as [string, string]));

const CONSONANTS: ReadonlyArray<readonly [string, string]> = [
  ['ksh', 'क्ष'], ['dny', 'ज्ञ'], ['gny', 'ज्ञ'], ['chh', 'छ'], ['sh', 'श'], ['ch', 'च'], ['kh', 'ख'], ['gh', 'घ'], ['th', 'थ'], ['dh', 'ध'], ['ph', 'फ'], ['bh', 'भ'], ['jh', 'झ'], ['zh', 'झ'],
  ['ck', 'क'], ['k', 'क'], ['g', 'ग'], ['j', 'ज'], ['t', 'त'], ['d', 'द'], ['n', 'न'], ['p', 'प'], ['b', 'ब'], ['m', 'म'], ['y', 'य'], ['r', 'र'], ['l', 'ल'], ['v', 'व'], ['w', 'व'],
  ['s', 'स'], ['h', 'ह'], ['z', 'झ'], ['f', 'फ'], ['q', 'क'], ['c', 'क'], ['x', 'क्ष'],
];
/** Vowel: [letter on its own, sign after a consonant]. */
const VOWELS: ReadonlyArray<readonly [string, string, string]> = [
  ['aa', 'आ', 'ा'], ['ai', 'ऐ', 'ै'], ['au', 'औ', 'ौ'], ['ou', 'औ', 'ौ'], ['ee', 'ई', 'ी'], ['ii', 'ई', 'ी'], ['oo', 'ऊ', 'ू'], ['uu', 'ऊ', 'ू'],
  ['a', 'अ', ''], ['i', 'इ', 'ि'], ['u', 'उ', 'ु'], ['e', 'ए', 'े'], ['o', 'ओ', 'ो'],
];
const VIRAMA = '्';
const LONG: Readonly<Record<string, readonly [string, string]>> = { a: ['आ', 'ा'], i: ['ई', 'ी'], u: ['ऊ', 'ू'] };

type Sound = { v: boolean; key: string; letter: string; sign: string };

function sounds(w: string): Sound[] {
  const out: Sound[] = [];
  for (let i = 0; i < w.length; ) {
    const v = VOWELS.find(([k]) => w.startsWith(k, i));
    const c = v ? undefined : CONSONANTS.find(([k]) => w.startsWith(k, i));
    const key = v?.[0] ?? c?.[0] ?? w[i]!;
    out.push({ v: !!v, key, letter: v?.[1] ?? c?.[1] ?? key, sign: v?.[2] ?? '' });
    i += key.length;
  }
  return out;
}

/** How the consonant `a` meets `b`: "joined" (क्त), a dot (ंत), or two whole letters (लक). */
function join(a: string, b: string, last: boolean): 'joined' | 'dot' | 'apart' {
  if (a === b) return 'joined';
  if (a === 'n' && !/^(y|v|w|h|m|r|l)$/.test(b)) return 'dot';
  if (a === 'm' && /^(p|b|bh|ph)$/.test(b)) return 'dot';
  if (a === 'r' || /^(y|r|v|w)$/.test(b) || (b === 'h' && /^[nml]$/.test(a)) || (a === 'h' && /^[mn]$/.test(b))) return 'joined';
  if (/^(s|sh)$/.test(a) && /^(t|th|k|kh|p|n|m|l)$/.test(b)) return 'joined';
  if (/^(k|p|t|d|g|dh|gh|b|ksh)$/.test(a) && /^(t|m|n|dh)$/.test(b)) return 'joined';
  if ((a === 'l' && b === 'p') || (a === 'c' && b === 'ch') || (a === 't' && /^(th|s)$/.test(b)) || (a === 'd' && b === 'dh')) return 'joined';
  return last ? 'joined' : 'apart';
}

function byRule(w: string): string {
  const s = sounds(w);
  let out = '';
  s.forEach((x, i) => {
    const prev = s[i - 1];
    const next = s[i + 1];
    const end = i === s.length - 1;
    if (x.v) {
      // Long at the end (सीमा, जोशी, राजू), and the first "a" of short names such as Sane or Mali.
      const long =
        (end && s.length > 1) || (x.key === 'a' && i <= 1 && s.length === i + 3 && !next?.v && /^[ei]$/.test(s[i + 2]!.key)) || (x.key === 'i' && i === s.length - 2 && next?.key === 'sh');
      const [letter, sign] = (long ? LONG[x.key] : undefined) ?? [x.letter, x.sign];
      // "ia", "io": Mariya and Maria alike.
      const glide = prev?.v && /^(i|ee)$/.test(prev.key) && /^(a|o|aa)$/.test(x.key);
      out += !prev || (prev.v && !glide) ? letter : glide ? `य${sign}` : sign;
      return;
    }
    if (x.key === 'n' && next && !next.v && join('n', next.key, false) === 'dot') {
      out += 'ं';
      return;
    }
    if (x.key === 'm' && next && !next.v && join('m', next.key, false) === 'dot') {
      out += 'ं';
      return;
    }
    let letter = x.letter;
    if (x.key === 'n' && prev && !prev.v && /^(r|sh)$/.test(prev.key)) letter = 'ण';
    if (x.key === 'sh' && next && /^(t|th|n)$/.test(next.key)) letter = 'ष';
    if (prev?.key === 'sh' && x.key === 't') letter = 'ट';
    if (prev?.key === 'sh' && x.key === 'th') letter = 'ठ';
    // Surnames in -nde and -the: Lokhande, Marathe.
    if (i === s.length - 2 && next?.key === 'e' && s.length > 3) letter = x.key === 'd' ? 'ड' : x.key === 'th' ? 'ठ' : letter;
    out += letter;
    if (next && !next.v && join(x.key, next.key, i === s.length - 2) === 'joined') out += VIRAMA;
  });
  return out;
}

function convert(w: string): string {
  const known = words.get(w);
  if (known) return known;
  for (const [ending, deva] of ENDINGS) {
    const stem = w.slice(0, -ending.length);
    if (!w.endsWith(ending) || stem.length < 2) continue;
    const vowel = /^[\u093e-\u094c]/.test(deva);
    // An ending that starts with a vowel sign needs a consonant before it.
    if (vowel && /[aeiou]$/.test(stem)) continue;
    // "krishna" + "kant" is कृष्णकांत: inside a compound the list's final आ is short.
    const first = (words.get(stem) ?? byRule(stem)).replace(/ृष्णा$/, 'ृष्ण');
    return first + deva;
  }
  // A dental "Rut-" is the ऋतु of Rutuja, and "Kanch-" the gold of कांचन.
  if (/^rut[aeiou]/.test(w)) return `ऋ${byRule(w.slice(2))}`;
  if (/^kanch/.test(w)) return `कां${byRule(w.slice(3))}`;
  return byRule(w);
}

/** Whether a word comes from the list of names, so that its spelling is sure. */
export const isListedName = (word: string): boolean => words.has(word.toLowerCase());

/** `text` with every word in English letters written in Devanagari; everything else as it is. */
export function devanagariName(text: string): string {
  return text.normalize('NFC').replace(/([A-Za-z]+)(\.?)/g, (_m, w: string, dot: string) => {
    const out = convert(w.toLowerCase());
    return out.endsWith('.') ? out : out + (w.length === 1 ? '' : dot);
  });
}
