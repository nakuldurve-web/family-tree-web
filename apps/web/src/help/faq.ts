/**
 * The help page's questions and answers, for relatives who rarely use apps: short, one step
 * at a time, naming buttons exactly as the screen shows them (test/help.test.ts checks that).
 * Say only what the app does today. English only, like i18n.ts.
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
        a: ['Links stop working after some days, and many work only once. Ask the person who invited you for a new one.'],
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
        id: 'marathi-name',
        q: 'Can I write the name in Marathi as well?',
        a: ['Yes. In “Edit”, tap “Name in another script” and type it in Devanagari.'],
      },
      {
        id: 'add-photo',
        q: 'How do I add a photo?',
        steps: ['Tap the person.', 'Under “Photos”, tap “Add photo” and choose one from your phone.'],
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
        a: ['Do not worry. After some changes, such as deleting a person, an “Undo” button appears for a few seconds. Otherwise open “Edit” and put it right, or message the admin.'],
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
          'You can download the family details first. If others still use the tree, hand it over to one of them instead.',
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
