/**
 * Demo content for the seed. Images are hot-linked from Unsplash (free to use under the
 * Unsplash License, https://unsplash.com/license); YouTube materials are public TED/Stanford talks.
 * Everything here is fictional: names, phone numbers and stories are made up.
 */
const img = (id, w = 1200, h = 0) => `https://images.unsplash.com/photo-${id}?auto=format&fit=crop&w=${w}${h ? `&h=${h}` : ''}&q=80`;
const face = (id) => `https://images.unsplash.com/photo-${id}?auto=format&fit=crop&crop=faces&w=400&h=400&q=80`;

const PASSWORD = '@1venued';
const EMAIL_DOMAIN = 'seed.1venue.live';

// key, display name, username, avatar, bio, phone, prefs
const USERS = [
  ['adaeze', 'Adaeze Okafor', 'adaeze', face('1531123897727-8f129e1688ce'), 'Worship leader and choir director in Enugu. I host Sunday Praise Night and a midweek Bible study on 1venue. 🎶', '+2348000000101', { theme: 'light', accent: '#e11d48', accent2: '#f59e0b', bible: 'ibo_bib' }],
  ['chinedu', 'Chinedu Eze', 'chinedu.eze', face('1531384441138-2736e62e0919'), 'Product designer in Lagos. I run Lagos Design Circle, hands-on Figma workshops for new designers.', '+2348000000102', { theme: 'dark', accent: '#7c3aed', accent2: '#db2777', bible: 'eng_kjv' }],
  ['ibrahim', 'Ibrahim Musa', 'ibrahim.musa', face('1506277886164-e25aa3f4ef7f'), 'Qur’an teacher in Kano. Weekly tafsir circle every Friday after Jumu’ah, in Hausa and English.', '+2348000000103', { theme: 'system', accent: '#059669', accent2: '#0891b2', bible: 'hau_bib', quran: 'quran_en_sahih' }],
  ['tobi', 'Tobi Alade', 'tobi.alade', face('1522529599102-193c0d76b5b6'), 'Host of Naija Tech Talk: candid conversations with the people building Africa’s internet.', '+2348000000104', { theme: 'dark', accent: '#2563eb', accent2: '#7c3aed', bible: 'eng_kjv' }],
  ['ngozi', 'Ngozi Ike', 'ngozi.ike', face('1507152832244-10d45c7eda57'), 'Data scientist and mentor. I teach Python for Beginners live every Saturday morning.', '+2348000000105', { theme: 'light', accent: '#0d9488', accent2: '#2563eb', bible: 'ENGWEBP' }],
  ['emeka', 'Emeka Obi', 'emeka.obi', face('1543610892-0b1f7e6d8ac1'), 'Afrobeats producer and guitarist. Live studio jams from Surulere, Lagos.', '+2348000000106', { theme: 'dark', accent: '#ea580c', accent2: '#e11d48', bible: 'eng_kjv' }],
  ['aisha', 'Aisha Bello', 'aisha.bello', face('1488426862026-3ee34a7d66df'), 'Founder of a fashion label in Abuja. I host the Women in Business webinar series.', '+2348000000107', { theme: 'light', accent: '#db2777', accent2: '#7c3aed', bible: 'eng_kjv', quran: 'quran_en_sahih' }],
  ['sarah', 'Sarah Mensah', 'sarah.mensah', face('1520813792240-56fc4a3765a7'), 'Product lead, Accra ↔ London. Seminars on product strategy and storytelling.', '+2348000000108', { theme: 'system', accent: '#334155', accent2: '#2563eb', bible: 'ENGWEBP' }],
  ['yusuf', 'Yusuf Abdullahi', 'yusuf.abdullahi', face('1557862921-37829c790f19'), 'Community organiser in Kano. Town halls on youth jobs, grants and civic tech.', '+2348000000109', { theme: 'light', accent: '#b7791f', accent2: '#ea580c', bible: 'hau_bib', quran: 'quran_ar_uthmani' }],
  ['funke', 'Funke Adeyemi', 'funke.adeyemi', face('1567532939604-b6b5b0db2604'), 'Startup coach. I help founders tell their story in ten slides. Pitch masterclasses monthly.', '+2348000000110', { theme: 'light', accent: '#7c3aed', accent2: '#2563eb', bible: 'eng_kjv' }],
].map(([key, name, username, avatar, bio, phone, prefs]) => ({ key, name, username, avatar, bio, phone, prefs, email: `${username.replace(/\./g, '')}@${EMAIL_DOMAIN}` }));

const COVERS = {
  audience: img('1540575467063-178a50c2df87'), stage: img('1475721027785-f74eccf877e2'), presentation: img('1505373877841-8d25f7d46678'),
  hall: img('1511578314322-379afb476865'), worship: img('1438232992991-995b7058bbb3'), praise: img('1507692049790-de58290a4334'),
  concert: img('1501281668745-f7f57925c3b4'), lights: img('1514525253161-7a46d19cd819'), seminar: img('1524178232363-1fb2b075b655'),
  study: img('1522202176988-66273c2fd55f'), workshop: img('1552664730-d307ca884978'), meeting: img('1517048676732-d65bc937f952'),
  webinar: img('1588196749597-9ff075ee6b5b'), podcast: img('1478737270239-2f02b77fc618'), mic: img('1590602847861-f357a9332bbc'),
  quran: img('1609599006353-e629aaabfeae'), kaaba: img('1564769625905-50e93615e769'), students: img('1531482615713-2afd69097998'),
  confetti: img('1492684223066-81342ee5ff30'), crowd: img('1470229722913-7c0e2dbbafd3'), friends: img('1529156069898-49953e39b3ac'),
  reading: img('1491841550275-ad7854e35ca6'), laptop: img('1573164713714-d95e436ab8d6'), notes: img('1529070538774-1843cb3265df'),
  sunset: img('1506869640319-fe1a24fd76dc'), desks: img('1519389950473-47ba0277781c'), community: img('1528605248644-14dd04022da1'),
  group: img('1543269865-cbf427effbad'), team: img('1544027993-37dbfe43562a'),
};

// host, title, category, cover, language, tags, days from now (negative = past), hours long, speakers, description
const EVENTS = [
  ['adaeze', 'Sunday Praise Night: Igbo & English Worship', 'sermon', 'praise', 'ig', ['worship', 'praise', 'igbo'], 2, 2, ['emeka'], 'An evening of worship songs in Igbo and English with the Grace Chapel choir. Bring your requests. We will read Psalm 100 together.'],
  ['ibrahim', 'Friday Tafsir Circle: Surah Al-Kahf', 'class', 'quran', 'ha', ['quran', 'tafsir', 'hausa'], 5, 1.5, ['yusuf'], 'We read Surah Al-Kahf together and reflect on the story of the people of the cave. Hausa with English notes. All are welcome.'],
  ['tobi', 'Naija Tech Talk: Building for 200 Million Users', 'talk_show', 'podcast', 'en', ['tech', 'startups', 'africa'], 3, 1.5, ['sarah', 'chinedu'], 'Product, payments and infrastructure lessons from teams shipping to every corner of Nigeria. Live Q&A at the end.'],
  ['chinedu', 'Lagos Design Circle: From Figma to Prototype', 'workshop', 'workshop', 'en', ['design', 'figma', 'ux'], 6, 2, ['funke'], 'A hands-on session: we take one screen from sketch to a clickable prototype. Bring a laptop and a free Figma account.'],
  ['ngozi', 'Python for Beginners: Week 4 (Loops & Lists)', 'class', 'students', 'en', ['python', 'coding', 'beginners'], 1, 1.5, [], 'This week: for-loops, lists and a tiny project that counts words in a Bible chapter. Recording and notes shared afterwards.'],
  ['emeka', 'Studio Session: Afrobeats Live Jam', 'concert', 'lights', 'en', ['music', 'afrobeats', 'live'], 4, 2, ['adaeze'], 'Live from the studio: guitar, talking drum and keys. Request a song in the chat and watch it come together.'],
  ['aisha', 'Women in Business: Pricing with Confidence', 'webinar', 'laptop', 'en', ['business', 'women', 'pricing'], 8, 1, ['funke'], 'How to set prices that respect your work. Worksheets, real examples from Abuja and Lagos small businesses, and open Q&A.'],
  ['sarah', 'Product Strategy Seminar: Saying No Well', 'seminar', 'seminar', 'en', ['product', 'strategy', 'leadership'], 10, 1.5, ['tobi'], 'A practical seminar on roadmaps, trade-offs and the art of a kind, clear "no". Slides and a reading list included.'],
  ['yusuf', 'Kano Youth Fund Town Hall', 'meeting', 'community', 'ha', ['community', 'grants', 'kano'], 7, 1.5, ['ibrahim'], 'Open town hall about the new youth micro-grant: who can apply, how judging works, and your questions. Hausa and English.'],
  ['funke', 'Pitch Deck Masterclass: Ten Slides That Raise', 'presentation', 'presentation', 'en', ['pitch', 'startups', 'fundraising'], 9, 1.5, ['aisha'], 'We rebuild three real pitch decks live and explain every change. Founders can submit a deck for review.'],
  // past events (with a full session record)
  ['adaeze', 'Midweek Bible Study: Psalm 23', 'sermon', 'reading', 'en', ['bible', 'psalms', 'study'], -3, 1, [], 'A quiet hour in Psalm 23: the Lord is my shepherd. Reading, reflection and prayer requests.'],
  ['tobi', 'Naija Tech Talk: Fintech After Cashless', 'talk_show', 'stage', 'en', ['fintech', 'payments', 'tech'], -7, 1.5, ['sarah'], 'What the cashless policy taught founders about trust, agents and offline payments.'],
  ['ngozi', 'Python for Beginners: Week 3 (Variables)', 'class', 'notes', 'en', ['python', 'coding', 'beginners'], -6, 1.5, [], 'Variables, strings and input(). We wrote a greeting program in English, Igbo and Hausa.'],
  ['ibrahim', 'Tajweed Basics for Beginners', 'class', 'kaaba', 'ar', ['quran', 'tajweed', 'arabic'], -10, 1, [], 'The makharij (points of articulation) and the rules of noon saakinah, with live recitation practice.'],
];

// author, body, image cover key or null, days ago
const POSTS = [
  ['adaeze', 'Choir rehearsal tonight was something else. Sunday Praise Night is going to be special. Who is joining us? 🙌', 'worship', 1],
  ['adaeze', 'Thank you to everyone who came to Bible study. Here is the verse we closed with.', null, 3, { type: 'passage', reference: 'Psalm 23:1', text: 'The LORD is my shepherd; I shall not want.', translation: 'eng_kjv', short: 'KJV' }],
  ['chinedu', 'Workshop prep: 40 sticky notes, 3 markers, 1 very patient whiteboard. See you Saturday, designers.', 'workshop', 2],
  ['chinedu', 'Design tip: if you have to explain a button, it is not the button’s fault, it is the label’s.', null, 5],
  ['ibrahim', 'Our Friday circle continues with Surah Al-Kahf. Reading the first ten ayahs is a beautiful habit.', 'quran', 1, { type: 'passage', reference: 'Al-Ikhlas 1-4', text: 'Say, "He is Allah, [who is] One, Allah, the Eternal Refuge. He neither begets nor is born, nor is there to Him any equivalent."', translation: 'quran_en_sahih', short: 'Sahih' }],
  ['tobi', 'Last week’s fintech episode is up as a session recap. Huge thanks to Sarah for the sharp questions.', 'stage', 6],
  ['tobi', 'Hot take: the best Nigerian products are built for bad network days, not good ones.', null, 2],
  ['ngozi', 'Week 3 homework is in. So proud of this class: 31 people wrote their first Python program! 🐍', 'notes', 5],
  ['ngozi', 'Saturday’s lesson: loops. Bring a chapter of your favourite book; we will count its words together.', 'study', 1],
  ['emeka', 'New beat cooking in the studio. Talking drum + highlife guitar. Live jam on Thursday.', 'concert', 2],
  ['aisha', 'Pricing is a story you tell about your value. Webinar next week, and the worksheet is free for all attendees.', 'laptop', 3],
  ['sarah', 'Reading list for the product seminar: Inspired, Escaping the Build Trap, and The Mom Test.', 'seminar', 4],
  ['yusuf', 'Town hall next week on the Kano Youth Fund. Bring your questions, and bring a friend who should apply.', 'community', 2],
  ['funke', 'Your pitch deck has one job: get the next meeting. Masterclass slots are open.', 'presentation', 3],
  ['funke', 'Great energy at the founders’ meetup today. Africa is building. 🚀', 'team', 6],
];

const COMMENTS = [
  'This is beautiful 🙏', 'Count me in!', 'So helpful, thank you.', 'Saving this for later.', 'Can’t wait for this one.',
  'Brilliant session, learnt a lot.', 'Will the recording be shared?', 'Amen!', 'This is exactly what I needed today.', 'See you there 👋',
];

// owner, title, YouTube id (public talks), attach to event title (prefix match)
const MATERIALS = [
  ['sarah', 'The Danger of a Single Story - Chimamanda Ngozi Adichie (TED)', 'D9Ihs241zeg', 'Product Strategy Seminar'],
  ['ngozi', 'Grit: The Power of Passion and Perseverance (TED)', 'H14bBuluwB8', 'Python for Beginners: Week 4'],
  ['chinedu', 'Inside the Mind of a Master Procrastinator (TED)', 'arj7oStGLkU', 'Lagos Design Circle'],
  ['funke', 'Steve Jobs’ 2005 Stanford Commencement Address', 'UF8uR6Z6KLc', 'Pitch Deck Masterclass'],
  ['aisha', 'The Power of Vulnerability - Brené Brown (TED)', 'iCvmsMzlF7o', 'Women in Business'],
];

// Past sessions: event title prefix -> chat, poll, questions, transcript, summary
const SESSIONS = {
  'Midweek Bible Study': {
    chat: [['ngozi', 'Good evening everyone 🙏'], ['funke', 'Joining from Ibadan!'], ['adaeze', 'Welcome! We start with Psalm 23:1 in a moment.'], ['emeka', 'Amen. Please pray for my mum’s recovery.']],
    poll: ['Which verse spoke to you most?', ['Verse 1: The Lord is my shepherd', 'Verse 4: Though I walk through the valley', 'Verse 6: Goodness and mercy']],
    questions: [['funke', 'What does “restoreth my soul” mean in everyday life?', 'It means God brings us back to life and strength when we are worn out.']],
    transcript: [['adaeze', 'Welcome everyone to midweek Bible study. Tonight we are in Psalm twenty-three.'], ['adaeze', 'The Lord is my shepherd; I shall not want. Notice that David starts with trust, not with a request.'], ['ngozi', 'I love that. It changes how I read verse four.']],
    summary: '## Summary\n- Read Psalm 23 together in English and Igbo.\n- Theme: trust comes before requests (verse 1).\n- Prayer requests collected for health and exams.\n\n## Action items\n- Memorise Psalm 23:1–3 before next week.',
  },
  'Naija Tech Talk: Fintech': {
    chat: [['chinedu', 'The offline payments point is so real.'], ['sarah', 'Agents are the real infrastructure.'], ['yusuf', 'Greetings from Kano 👋'], ['tobi', 'Drop your questions in Q&A, we will take them at the end.']],
    poll: ['How do you pay for things most often?', ['Bank transfer', 'Card', 'Cash', 'USSD']],
    questions: [['yusuf', 'How do small traders build trust with new payment apps?', 'Agents and instant reversals. People trust a face they know and money they can get back.'], ['chinedu', 'Is USSD still worth building for?', 'Yes. Millions still use feature phones, and USSD works on bad network days.']],
    transcript: [['tobi', 'Welcome to Naija Tech Talk. Today we are talking fintech after the cashless policy.'], ['sarah', 'The big lesson was trust. When cash disappeared, people needed instant reversals.'], ['tobi', 'And agents became the front line of every payments company.']],
    summary: '## Summary\n- Cashless policy pushed transfers and agents to the front.\n- Trust drivers: instant reversals, familiar agents, clear SMS receipts.\n- USSD remains essential for feature-phone users.\n\n## Action items\n- Episode recap posted to the feed.',
  },
  'Python for Beginners: Week 3': {
    chat: [['funke', 'My first program works!!'], ['chinedu', 'print("Ndewo") 😄'], ['ngozi', 'Perfect! Now try input() for the name.']],
    poll: ['How confident do you feel with variables now?', ['Very confident', 'Getting there', 'Still confused']],
    questions: [['emeka', 'What is the difference between = and ==?', 'One equals sign stores a value; two compare values and give True or False.']],
    transcript: [['ngozi', 'A variable is a labelled box. name equals Ngozi puts my name in the box.'], ['ngozi', 'Now let us greet in three languages: Hello, Ndewo, Sannu.']],
    summary: '## Summary\n- Variables, strings and input().\n- Built a greeting program in English, Igbo and Hausa.\n\n## Homework\n- Ask for a name and a city, then print a sentence with both.',
  },
  'Tajweed Basics': {
    chat: [['yusuf', 'As-salamu alaykum everyone'], ['aisha', 'Wa alaykum as-salam 🌙'], ['ibrahim', 'We begin with the makharij of the throat letters.']],
    poll: ['Which rule should we practise next week?', ['Idgham', 'Ikhfa', 'Iqlab']],
    questions: [['aisha', 'How long should a natural madd be held?', 'Two counts, about the time it takes to open or close a finger twice.']],
    transcript: [['ibrahim', 'Today we learn where each letter comes from: the throat, the tongue and the lips.'], ['ibrahim', 'Listen carefully to the difference between ح and ه.']],
    summary: '## Summary\n- Points of articulation (makharij).\n- Rules of noon saakinah and tanween.\n\n## Practice\n- Recite Al-Fatihah daily with attention to madd.',
  },
};

// DMs: [a, b, [[sender, body], ...]]
const DMS = [
  ['tobi', 'sarah', [['tobi', 'Thanks again for joining the show!'], ['sarah', 'Anytime. Next time let’s do product + payments.'], ['tobi', 'Deal. I’ll send a date.']]],
  ['adaeze', 'emeka', [['adaeze', 'Can you play guitar for Sunday Praise Night?'], ['emeka', 'Yes! Send me the song list 🎸']]],
  ['ngozi', 'chinedu', [['chinedu', 'Your Python class is so good. Can I share the notes with my team?'], ['ngozi', 'Of course, they are public on my profile.']]],
  ['ibrahim', 'yusuf', [['yusuf', 'Will you open the town hall with a short dua?'], ['ibrahim', 'In shaa Allah, I will be there.']]],
  ['funke', 'aisha', [['funke', 'Your pricing worksheet is brilliant.'], ['aisha', 'Thank you! Shall we co-host in December?']]],
];

const VENUES = [['adaeze', 'Grace Chapel Live', ['emeka']], ['ibrahim', 'Friday Tafsir Room', ['yusuf']], ['tobi', 'Naija Tech Talk Studio', ['sarah']]];

const WHITEBOARDS = [
  ['chinedu', 'Prototype flow', 'Sketch → Wireframe → Prototype → Test'],
  ['ngozi', 'Python loops', 'for word in words:\n    count += 1'],
  ['sarah', 'Roadmap trade-offs', 'Impact ↑  Effort →'],
];

// owner, title, kind, category, priceKobo (null = free), payload — listed on /market
const MARKET = [
  ['adaeze', 'Sunday Worship Chord Charts', 'slides', 'Worship', 50000, { pages: [COVERS.worship, COVERS.praise] }],
  ['adaeze', 'Psalm 23 Study Notes', 'slides', 'Study', null, { pages: [COVERS.reading, COVERS.study] }],
  ['emeka', 'Studio Lighting Moodboard', 'image', 'Music', 10000, { url: COVERS.lights }],
  ['sarah', 'Product Strategy One-Pager', 'slides', 'Business', 250000, { pages: [COVERS.presentation, COVERS.notes] }],
  ['ngozi', 'Python Week 4 Slides', 'slides', 'Teaching', null, { pages: [COVERS.students, COVERS.laptop] }],
  ['chinedu', 'Lagos Design Moodboard', 'image', 'Training', 150000, { url: COVERS.workshop }],
  ['funke', 'Pitch Deck Checklist', 'slides', 'Business', null, { pages: [COVERS.seminar, COVERS.desks] }],
  ['aisha', 'Women in Business Workbook', 'slides', 'Business', 200000, { pages: [COVERS.team, COVERS.notes] }],
  ['ibrahim', 'Tafsir Reading Guide', 'slides', 'Study', null, { pages: [COVERS.quran, COVERS.reading] }],
  ['tobi', 'Naija Tech Talk: Opening Slides', 'slides', 'Teaching', 75000, { pages: [COVERS.mic, COVERS.webinar] }],
  ['yusuf', 'Kids Friday Circle Pictures', 'image', 'Kids', null, { url: COVERS.friends }],
  ['emeka', 'Afrobeats Session Stills', 'image', 'Music', 100000, { url: COVERS.concert }],
];


const PROJECTS = [
  {
    slug: 'seed-event-plan',
    owner: 'adaeze',
    title: 'Sunday Praise Night — event plan',
    description: 'Run-of-show, team roles and tech cues for the weekly praise night in Enugu.',
    visibility: 'public',
    message: 'Initial event plan',
    html: `<h1>Sunday Praise Night</h1>
<p>A 90-minute live gathering on 1venue. Host: Adaeze Okafor. Doors (the waiting room) open at 5:30pm, we go live at 6:00pm WAT.</p>
<h2>Purpose</h2>
<p>A midweek room for worship, scripture and a short word, with space for testimonies and prayer at the end. This plan is the working copy the team uses each week.</p>
<h2>Run of show</h2>
<table>
  <thead><tr><th>Time</th><th>Segment</th><th>Who</th><th>Notes</th></tr></thead>
  <tbody>
    <tr><td>17:30</td><td>Waiting room &amp; welcome slides</td><td>Chinedu (tech)</td><td>Play the looped welcome deck. Chat stays open.</td></tr>
    <tr><td>18:00</td><td>Opening &amp; welcome</td><td>Adaeze</td><td>Introduce the theme and the band.</td></tr>
    <tr><td>18:08</td><td>Worship set (3 songs)</td><td>Band</td><td>Click track in earpieces. Lyrics on the shared deck.</td></tr>
    <tr><td>18:28</td><td>Scripture — Psalm 100</td><td>Ibrahim</td><td>Read in English, then a short Igbo reflection.</td></tr>
    <tr><td>18:40</td><td>Word (12 minutes)</td><td>Adaeze</td><td>Keep to one story and one takeaway.</td></tr>
    <tr><td>18:55</td><td>Testimony &amp; prayer</td><td>Host + two guests</td><td>Raise-hand only. Mute others.</td></tr>
    <tr><td>19:20</td><td>Close &amp; announcement</td><td>Adaeze</td><td>Point to next week and the materials folder.</td></tr>
  </tbody>
</table>
<h2>Team</h2>
<ul>
  <li><strong>Host &amp; worship lead</strong> — Adaeze</li>
  <li><strong>Tech &amp; shared slides</strong> — Chinedu</li>
  <li><strong>Scripture</strong> — Ibrahim</li>
  <li><strong>Chat moderator</strong> — Ngozi</li>
</ul>
<h2>Tech cues</h2>
<ul>
  <li>Stage layout for the word; gallery during worship.</li>
  <li>Share the lyrics deck, not a raw window.</li>
  <li>Record locally if we promised a replay; never upload to our servers.</li>
  <li>If bandwidth drops, turn off the welcome loop and keep one camera on the host.</li>
</ul>
<h2>Checklist (Thursday)</h2>
<ul data-type="taskList">
  <li data-type="taskItem" data-checked="true"><p>Confirm the set list and key of each song</p></li>
  <li data-type="taskItem" data-checked="false"><p>Upload the lyrics deck to Materials</p></li>
  <li data-type="taskItem" data-checked="false"><p>Send the meeting link in the choir group</p></li>
  <li data-type="taskItem" data-checked="false"><p>Test mics 30 minutes before doors</p></li>
</ul>
<p>After the night, paste two highlights into the recap post and archive this week’s run of show under History.</p>`,
  },
  {
    slug: 'seed-meeting-minutes',
    owner: 'sarah',
    title: 'Meeting minutes template',
    description: 'A reusable agenda, decisions and actions template for weekly product meetings.',
    visibility: 'public',
    message: 'Add the minutes template',
    html: `<h1>Weekly product meeting — minutes</h1>
<p>Use this as a fresh copy each week. Fill the header first, then capture only decisions and actions — not a transcript of the discussion.</p>
<h2>Header</h2>
<ul>
  <li><strong>Date:</strong> Thursday, 12 November 2026 · 10:00–10:45 WAT</li>
  <li><strong>Attending:</strong> Sarah (chair), Chinedu, Ngozi, Funke</li>
  <li><strong>Apologies:</strong> Tobi</li>
  <li><strong>Last minutes:</strong> reviewed, no corrections</li>
</ul>
<h2>Agenda</h2>
<ol>
  <li>Review open actions from last week</li>
  <li>Launch readiness for the Accra seminar</li>
  <li>Mentorship slots for December</li>
  <li>Any other business</li>
</ol>
<h2>Discussion notes</h2>
<h3>1. Open actions</h3>
<p>The venue page now uses the new cover. The reminder email still needs a second look from Funke. No other actions slipped.</p>
<h3>2. Accra seminar</h3>
<p>Registration is at 68 of 80. We will open a waitlist on Monday rather than raising the cap, so the workshop rooms stay comfortable. Chinedu will share a one-page brief with the facilitators by Friday.</p>
<h3>3. Mentorship slots</h3>
<p>December has four free slots. We agreed to hold two for returning mentees and open two on the public form next week.</p>
<h2>Decisions</h2>
<ul>
  <li>Keep the Accra cap at 80 and start a waitlist on Monday.</li>
  <li>Reserve two December mentorship slots for returning mentees.</li>
  <li>Do not add a fourth speaker to the seminar; the current bench is enough.</li>
</ul>
<h2>Actions</h2>
<table>
  <thead><tr><th>Action</th><th>Owner</th><th>Due</th></tr></thead>
  <tbody>
    <tr><td>Open the Accra waitlist on the event page</td><td>Sarah</td><td>Mon 16 Nov</td></tr>
    <tr><td>Send the one-page facilitator brief</td><td>Chinedu</td><td>Fri 13 Nov</td></tr>
    <tr><td>Rewrite the reminder email and share a draft</td><td>Funke</td><td>Wed 18 Nov</td></tr>
    <tr><td>Publish two December mentorship slots</td><td>Ngozi</td><td>Tue 17 Nov</td></tr>
  </tbody>
</table>
<p>Next meeting: Thursday 19 November, same time. Chair: Chinedu.</p>`,
  },
  {
    slug: 'seed-conference-proposal',
    owner: 'chinedu',
    title: 'Lagos Design Circle — conference proposal',
    description: 'A one-day conference proposal covering audience, programme, budget outline and venue needs.',
    visibility: 'public',
    message: 'First draft of the conference proposal',
    html: `<h1>Lagos Design Circle Conference</h1>
<p><em>A one-day, in-person and live-streamed gathering for product and visual designers in Lagos. Draft for partners and the venue host.</em></p>
<h2>The idea</h2>
<p>We already run monthly hands-on workshops. A yearly conference would give that community a full day of talks, critiques and a hiring corner, without losing the practical tone people come to us for. We want 250 people in the room and a live stream on 1venue for everyone who cannot travel.</p>
<h2>Who it is for</h2>
<ul>
  <li>Product, visual and content designers with 1–7 years of experience</li>
  <li>Design leads who want to hire or mentor</li>
  <li>Students in their final year, with 30 complementary seats</li>
</ul>
<h2>Programme outline</h2>
<table>
  <thead><tr><th>Block</th><th>Format</th><th>Rooms</th></tr></thead>
  <tbody>
    <tr><td>Opening keynote</td><td>Talk, 25 minutes</td><td>Main hall + live stream</td></tr>
    <tr><td>Morning talks</td><td>Three 20-minute talks</td><td>Main hall + live stream</td></tr>
    <tr><td>Workshops</td><td>Two 75-minute sessions, booked in advance</td><td>Breakout A / B (not streamed)</td></tr>
    <tr><td>Critique clinic</td><td>Small-group portfolio reviews</td><td>Breakout C</td></tr>
    <tr><td>Closing conversation</td><td>Panel, 40 minutes</td><td>Main hall + live stream</td></tr>
  </tbody>
</table>
<h2>Venue and technical needs</h2>
<ul>
  <li>A hall for 250 with a clear stage and two breakout rooms of 40.</li>
  <li>Stable uplink for a 1venue live stream: host camera, slides, and a backup phone bond.</li>
  <li>Quiet room for speakers to join a pre-show check 45 minutes before doors.</li>
</ul>
<h2>Budget outline (NGN, first pass)</h2>
<ul>
  <li>Venue and technical crew — 4.2m</li>
  <li>Speaker travel and modest honoraria — 1.8m</li>
  <li>Live stream and captions — 0.9m</li>
  <li>Student seats and access support — 0.5m</li>
  <li>Contingency (10%) — 0.74m</li>
</ul>
<p>Ticket income at ₦25,000 for 200 paid seats covers the floor. Partners would fund the student seats and the live stream so the day stays accessible. A detailed sheet will follow once the venue is confirmed.</p>
<h2>Ask</h2>
<p>We are looking for a venue partner for a Saturday in March, and two programme partners who can help with speakers and student tickets. This draft is public so collaborators can comment directly on the document.</p>`,
  },
];

module.exports = { PASSWORD, EMAIL_DOMAIN, USERS, COVERS, EVENTS, POSTS, COMMENTS, MATERIALS, MARKET, SESSIONS, DMS, VENUES, WHITEBOARDS, PROJECTS, img };
