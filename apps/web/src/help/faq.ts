/**
 * The help page's questions and answers, for relatives who rarely use apps: short, one step
 * at a time, naming buttons exactly as the screen shows them (test/help.test.ts checks that).
 * Say only what the app does today. The Marathi page is
 * src/locales/faq.mr.ts: change both together.
 */
export interface Faq {
  /** Address of the question: /help#id. */
  id: string;
  q: string;
  /** Paragraphs. */
  a?: string[];
  /** Numbered steps, after the paragraphs. */
  steps?: string[];
  /** Closing remarks, after the steps. */
  notes?: string[];
  /** Ends with the button that downloads the empty family spreadsheet. */
  template?: true;
}

export interface FaqSection {
  id: string;
  title: string;
  items: Faq[];
}

export const FAQ: readonly FaqSection[] = [
  {
    id: 'joining',
    title: 'Joining from an invitation',
    items: [
      {
        id: 'how-to-join',
        q: 'I got a link on WhatsApp. What do I do?',
        steps: [
          'Tap the link, then “Open the invitation”.',
          'Tap “Continue with Google”.',
          'Google’s own page opens. Tap your name or Gmail address. If Google asks for a password, it is your normal Gmail password.',
          'You come back to the family tree. Tap “Join the tree”.',
        ],
        notes: ['That is all. Next time, open the same website and you are usually still signed in.'],
      },
      {
        id: 'is-it-safe',
        q: 'Is it safe to continue with Google?',
        a: [
          'You type your password only on Google’s page, never on ours, and we never see it.',
          'Google tells us your name, email address and profile photo. We cannot see your Gmail, contacts, Google Photos or files.',
          'If you do not know the person who invited you, do not continue. Phone them first.',
        ],
      },
      {
        id: 'no-google',
        q: 'I do not have a Google account. How do I join?',
        steps: [
          'Open the invitation and tap “Continue with Google”.',
          'On Google’s page tap “Create account”, and choose that it is for your personal use.',
          'Fill in your name and date of birth.',
          'When Google suggests a new Gmail address, you can choose to use your existing email instead. Google sends a code to that address; type it in.',
          'Choose a password. You come back to the family tree; if not, open the invitation link again. Tap “Join the tree”.',
        ],
        notes: [
          'It is free. Google may also ask for a mobile number, to check that you are a real person.',
          'If you do not want an account, ask the person who invited you to add your details for you. You can join later.',
        ],
      },
      {
        id: 'google-problem',
        q: 'Google shows an error or says “Access blocked”',
        a: [
          'If it says the browser is not secure, open the invitation link in Chrome or Safari instead.',
          'If it says “Access blocked”, take a picture of the screen and send it to the person who invited you. They need to change a setting; you have done nothing wrong.',
        ],
      },
      {
        id: 'link-expired',
        q: 'The link says it has expired or was already used',
        a: [
          'If you have already joined, sign in with the same Google account: you go to your family tree, and need no new link.',
          'If not, ask the person who invited you for a new one. Links stop working after some days, and many work only once.',
        ],
      },
      {
        id: 'install',
        q: 'Do I need to install anything or pay?',
        a: ['No. It opens in your phone’s or computer’s browser, and nobody will ask you for a card or payment to join.'],
      },
    ],
  },
  {
    id: 'first-steps',
    title: 'Your first steps in the tree',
    items: [
      {
        id: 'find-myself',
        q: 'How do I find myself?',
        steps: ['Tap “People” and type your name in the search box.', 'Tap your name.', 'If you see the button “This is me”, tap it. An admin may have to confirm it.'],
        notes: ['Once the tree knows who you are, it shows what you call each relative: Kaka, Mama, Atya and so on. If your invitation was made for you by name, this is already done.'],
      },
      {
        id: 'move-around',
        q: 'How do I move around the tree?',
        a: ['Drag with one finger to move. Pinch with two fingers to zoom, or use the + and − buttons. Tap a person to see their details.'],
      },
      {
        id: 'marathi-site',
        q: 'Can I see the whole website in Marathi?',
        a: [
          'Yes. Tap the button “मराठी” at the top of the first page. Inside a family tree, tap ⋮ and then “मराठीत पाहा (Marathi)”. Tap “English” in the same places to go back.',
          'Only your own phone or computer changes; others go on seeing the language they chose.',
        ],
      },
      {
        id: 'first-things',
        q: 'What should I fill in first?',
        a: ['Your own birth date and a photo, then your husband or wife, your children and your parents. A year is enough if you do not know the exact date.'],
      },
    ],
  },
  {
    id: 'entering',
    title: 'Adding and correcting details',
    items: [
      {
        id: 'add-relative',
        q: 'How do I add a relative?',
        steps: ['Tap the person they are related to. To add your son, tap yourself.', 'Under “Add a relative”, choose for example “+ Son”.', 'Type their first name and surname, and anything else you know.', 'Tap “Save”.'],
        notes: ['Please search under “People” first, so nobody is added twice.'],
      },
      {
        id: 'fix-name',
        q: 'A name is wrong. How do I correct it?',
        steps: [
          'Tap the person, then “Edit”.',
          'Correct the first name, middle name, surname or nickname. You are editing the name the tree shows.',
          'Look under “Other names” too. A birth name, married name or wrong entry can be changed or removed there.',
          'Tap “Save”.',
        ],
        notes: ['Write a pet name such as Bhau or Tai under “Nickname”, not under “Surname”.', 'No “Edit” button? Tap “Message the admin” on that person and say what is wrong.'],
      },
      {
        id: 'middle-name',
        q: 'Where does the middle name come from?',
        a: ['When names are shown the Marathi way, the tree adds the father’s name, or for a married woman her husband’s name, by itself. Fill in “Middle name” only if it should be something else.'],
      },
      {
        id: 'maiden-name',
        q: 'How do I write a woman’s name before marriage?',
        steps: ['Tap her, then “Edit”.', 'Tap “Name before marriage”, or look for those fields if they are already open.', 'Type her surname before marriage. Fill in the first name only if it was changed.', 'Tap “Save”.'],
        notes: ['This is optional. The tree goes on showing her present name, with her whole name before marriage below it in the box. “People” finds her by either.'],
      },
      {
        id: 'marathi-name',
        q: 'Can I write the name in Marathi as well?',
        a: ['Yes. In “Edit”, tap “Name in another script” and type it in Devanagari. When the website is shown in Marathi, names typed in English letters appear in Devanagari by themselves; correct one here if it comes out wrong.'],
      },
      {
        id: 'add-photo',
        q: 'How do I add a photo?',
        steps: ['Tap the person.', 'Under “Photos”, tap “Add photo” and choose one from your phone.'],
      },
      {
        id: 'album-links',
        q: 'Who sees the photo albums below the tree, and how are they changed?',
        a: [
          'Everyone who has joined the tree sees them, unless a link is marked “Only the owner and admins”.',
          'Editors, admins and the owner can change them: tap “Edit links” below the tree, or ⋮ and then “Family notes & albums”. There you can add, edit or remove a link.',
          'The tree keeps only the link and its name. The pictures stay in Google Drive, so add or delete pictures there. If no pictures show, the folder’s owner has to share it in Google Drive with anyone who has the link.',
        ],
      },
      {
        id: 'what-i-call',
        q: 'The word for a relative is wrong, or our family says it differently',
        a: [
          'Tap the person. “What do I call them?” has two answers. The first is the word for the relationship, used for everyone related to you in the same way: tap “Correct this word”.',
          'The second is what you alone call this one person. Only you see it.',
        ],
      },
      {
        id: 'mistake',
        q: 'I made a mistake. Can I spoil the tree?',
        a: ['Do not worry. After some changes, such as deleting a person, an “Undo” button appears for a few seconds. Otherwise open “Edit” and put it right, or message the admin. Admins: save a backup before big changes.'],
      },
      {
        id: 'waiting',
        q: 'My change does not show for others',
        a: ['If you were invited as a Contributor, your changes first go to an admin or editor to approve. You can see them under “Review”. If you were offline, they are sent when you are connected again.'],
      },
    ],
  },
  {
    id: 'people-and-admins',
    title: 'Admins, and who can do what',
    items: [
      {
        id: 'contact-admin',
        q: 'How do I reach the admin of my family tree?',
        steps: ['Open the family tree.', 'Tap the ⋮ button at the top, then “Message the admin”. On a person’s page, the same button also says who your message is about.', 'Write your message and tap “Send”.'],
        notes: ['You can see the admins’ names there. They read your message in the app and see your name and email address, so they can answer you. For something urgent, phone them or use “Send on WhatsApp”.'],
      },
      {
        id: 'roles',
        q: 'Who can change what?',
        a: [
          'The person who invites you chooses what you can do.',
          'Viewer: sees the tree and edits only their own details. Contributor: suggests changes, which someone approves. Editor: adds and edits anyone. Admin: also invites people and approves requests. Owner: can do everything. This is the person who started the tree, unless they handed it over.',
          'To see who has joined and what each person can do, tap ⋮ and then “Members”.',
        ],
      },
      {
        id: 'manage-members',
        q: 'I am the owner or an admin. How do I change what someone can do, or remove them?',
        steps: ['Open the family tree, tap ⋮, then “Members”.', 'Tap “Change” beside the person.', 'Choose what they can do and tap “Save”. To take them out, tap “Remove from this tree”.'],
        notes: ['Removing someone only stops them opening the tree. Their place in the family and everything they added stay. Only the owner can change another admin.'],
      },
      {
        id: 'hand-over',
        q: 'Can I hand the family tree over to someone else?',
        a: ['Yes, if you are the owner. They must have joined the tree first. Tap ⋮, then “Members”, “Change” beside their name, and “Make them the owner”. You stay on as an admin, and only they can give it back.'],
      },
      {
        id: 'which-invitation',
        q: 'Should I send one link to the WhatsApp group, or a link to each person?',
        a: [
          'A link for one person is better for close family. Under “Invite”, choose their name in “For a person in the tree”. They join as that person, so they need not search for themselves, nobody can pick the wrong name, and the tree at once shows what they call everyone. The link works once.',
          'One link for a group is quicker for many people. Choose how many may use it, up to 20. Each of them must then find themselves and tap “This is me”, and an admin confirms it. Anyone the message is forwarded to can use it too, so choose Viewer or Contributor.',
        ],
      },
      {
        id: 'when-to-invite',
        q: 'When should I start inviting people?',
        steps: [
          'First check the main branches yourself: names, who belongs to whom, and the order of brothers and sisters.',
          'Tap ⋮ and then “See the tree as someone else”, and look at it as one person from each branch.',
          'Tap ⋮ and then “Save a backup”.',
          'Invite two or three people who will tell you honestly what is wrong or confusing.',
          'Then invite the others, one branch at a time.',
        ],
        notes: ['It need not be complete. Relatives like to add what is missing, but they notice at once if their own family is wrong.'],
      },
      {
        id: 'see-as',
        q: 'Can I check how the tree looks to a relative before they complain?',
        a: [
          'Yes, if you are the owner or an admin. Tap ⋮, then “See the tree as someone else”, and choose the person. On a person’s page there is a button for it too.',
          'You see their view, their words for everyone, and only what they may see. Nothing can be changed there. Tap “Back to my view” to return.',
        ],
      },
      {
        id: 'no-invite',
        q: 'I have no invitation. Can I start my own family tree?',
        a: ['Yes. Sign in and tap “Create a family tree”. You become its owner, with full admin rights in that tree and no other. It starts empty and nobody else can see it until you invite them.'],
      },
      {
        id: 'second-tree',
        q: 'I joined by invitation. Can I also start a separate tree?',
        a: [
          'Yes, with the same Google account. Go back to “Your family trees” and tap “Create a family tree”. You are the owner there, and keep the role you were given in the tree you were invited to.',
          'The two trees are separate: people and photos in one do not appear in the other.',
        ],
      },
      {
        id: 'other-admins',
        q: 'Can the admin of another family see our tree?',
        a: ['No. An admin’s rights end at their own tree. To see yours, they must be invited to it like anyone else.'],
      },
    ],
  },
  {
    id: 'backup',
    title: 'Backups and family files',
    items: [
      {
        id: 'save-backup',
        q: 'How do I save the whole tree, with photos?',
        steps: ['You must be the owner or an admin. Tap ⋮, then “Save a backup”.', 'Tap “Prepare the backup” and wait until the photos are collected.', 'Tap “Save the file”. You get one zip file.'],
        notes: ['Do this before big changes, and now and then. Keep the file somewhere safe: it holds private details of living people.'],
      },
      {
        id: 'import-file',
        q: '“Import a family file” is grey. How do I import a file or a backup?',
        a: ['A file can only go into a new, empty tree, so that it can never mix with or overwrite a family that is already there. You are the owner of a tree you create, so you can always do this:'],
        steps: ['Go back to “Your family trees” and tap “Create a family tree”.', 'In the new tree, tap “Import a family file” and choose the file.', 'Check the numbers and confirm.', 'If the file is a backup with photos, tap the button that adds the photos.'],
        notes: ['The old tree stays as it is until you delete it. People have to be invited to the new tree again.'],
      },
      {
        id: 'spreadsheet',
        q: 'Can I start our family tree from a spreadsheet?',
        steps: [
          'Tap “Download the template” below, and open the file in Excel or Google Sheets.',
          'On the sheet People, write one row for each person. For the father, the mother, and the husband or wife, write that person’s number from the first column. The first sheet explains every column, and the last one shows a finished example.',
          'Write brothers and sisters one below the other, the eldest first.',
          'Save it as an Excel file (xlsx). In Google Sheets: File, Download, Microsoft Excel.',
          'On this website, tap “Create a family tree”, then “Import a family file”, and choose your file.',
        ],
        notes: [
          'If something does not fit, such as a number nobody has, the website lists the rows to correct and imports nothing. Correct them and choose the file again.',
          'Your own list works too if its first row names the columns as the template does. Photos are added in the tree afterwards.',
        ],
        template: true,
      },
      {
        id: 'save-spreadsheet',
        q: 'Can I get our tree as a spreadsheet?',
        a: [
          'Yes, if you are the owner or an admin. Tap ⋮, then “Save a backup”, then “Prepare the spreadsheet” and “Save the spreadsheet”.',
          'It is good for reading, printing and checking names together. It has no photos and not every detail, so it does not replace the backup with photos.',
          'Changes you make in the spreadsheet do not reach this tree by themselves: a file can only be imported into a new, empty tree.',
        ],
      },
      {
        id: 'which-files',
        q: 'Which files can be imported?',
        a: [
          'A family spreadsheet laid out like our template (xlsx), a backup from this app (zip, with photos), a GEDCOM file (ged) from another family tree program, or the spreadsheet of the old family website (xlsx).',
        ],
      },
      {
        id: 'inside-backup',
        q: 'What is inside a backup?',
        a: [
          'A zip file with three things: tree.json holds the family, the photos folder holds the pictures with people’s names in the file names, and README.txt explains it.',
          'In tree.json each person has a number, called an id. Names, parents and children, couples, dates, places, notes and photos are separate lists that point to those ids. That is how one person can have two names or appear in two branches without being written twice.',
          'Not inside: who has joined and what they can do, invitations, pictures that are only linked from Google Drive, and what relatives keep to themselves.',
        ],
      },
    ],
  },
  {
    id: 'privacy',
    title: 'Privacy',
    items: [
      {
        id: 'who-sees',
        q: 'Who can see our family’s details?',
        a: [
          'Only people who were invited to this tree and joined it. It is not public.',
          'Email addresses and phone numbers of relatives are shown only to the admins and to the person themselves. For children under 18 with a birth date in the tree, other members see only the name and the family links.',
          'The people who run this website keep it working and can technically reach the stored data. They are not members of your tree.',
        ],
      },
      {
        id: 'remove-me',
        q: 'I do not want to be in the tree',
        a: ['Tell the admin with “Message the admin”. They can remove your details, or some of them.'],
      },
      {
        id: 'leave',
        q: 'How do I leave a family tree?',
        a: ['Open the tree, tap ⋮, then “Leave this tree”. You stay in it as a relative, and what you added stays. To come back, you need a new invitation. The owner has to hand the tree over first.'],
      },
      {
        id: 'delete-tree',
        q: 'I own a family tree. How do I delete it?',
        a: [
          'Tap ⋮, then “Delete this tree”, and type its name. All people, photos and notes are deleted for everyone, and nobody can bring them back.',
          'Save a backup first; the same screen offers it. If others still use the tree, hand it over to one of them instead.',
        ],
      },
      {
        id: 'delete-account',
        q: 'How do I delete my account?',
        a: [
          'Tap the round picture or letter at the top right, then “Delete my account”. Your sign-in, name and email address are deleted and you leave every tree. It cannot be undone.',
          'You stay in the family tree as a relative, and what you added stays. If you want that removed, message the admin first. If you own a family tree, hand it over or delete it first.',
        ],
      },
      {
        id: 'sign-out',
        q: 'I used someone else’s phone. How do I sign out?',
        a: ['Tap the round picture or letter at the top right, then “Sign out”.'],
      },
    ],
  },
];
