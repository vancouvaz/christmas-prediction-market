'use strict';

/*
 * Christmas Day prediction market.
 * One process, no database: state lives in memory and is written to data/state.json.
 *   /        phone page (join, bet, ask a question)
 *   /tv      TV board
 *   /admin   admin desk (PIN printed in the terminal at start)
 * The score is play points only. The prize pool split is shown on the admin page; nothing is sent on-chain.
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

let QRCode = null;
try { QRCode = require('qrcode'); } catch (_) { QRCode = null; } // the TV falls back to the typed address

// ---------------------------------------------------------------- config

const PORT = intInRange(process.env.PORT, 1, 65535, 3000);
const HOST = '0.0.0.0';
const ROOT = __dirname;
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(ROOT, 'data');
const STATE_FILE = path.join(DATA_DIR, 'state.json');
const BACKUP_FILE = path.join(DATA_DIR, 'state.backup.json');
const PUBLIC_DIR = path.join(ROOT, 'public');
const BOOT_ID = Date.now().toString(36);

const LIMITS = Object.freeze({
  bodyBytes: 8 * 1024,
  nameMax: 20,
  questionMin: 8,
  questionMax: 140,
  noteMax: 500,
  deskNoteMax: 2000,
  titleMax: 40,
  optionMax: 24,
  optionsMin: 2,
  optionsMax: 16,
  players: 150,
  markets: 400,
  pendingPerPlayer: 5,
  tradesKept: 300,
  historyKept: 600,
  sseClients: 300,
  maxBet: 1000000,
  maxPool: 100, // dollars: the host caps the real prize pool at 100
  closeHorizonMs: 72 * 3600 * 1000,
});

/**
 * The groups on the phones and the TV. Each word that fits gives points to its group: `sure` 3, `likely` 2, `maybe` 1.
 * The group with the most points wins, the first one on a tie, and no points at all means "Everything else".
 * The host can pick another group in the admin desk.
 */
const wordList = (words) => new RegExp('\\b(?:' + words + ')\\b', 'gi');
const CATEGORIES = Object.freeze([
  {
    id: 'drama', name: 'Jokes and drama',
    sure: wordList("melt ?downs?|tantrums?|cry|cries|cried|crying|tears|teary|sob\\w*|scream\\w*|yell\\w*|shout\\w*|argu\\w+|fights?|fighting|squabbl\\w*|bicker\\w*|wrestl\\w*|headlock|beef(?:s|ing)? (?:\\([^)]*\\) )?with|beefing|beef between|(?<!\\b(?:have|the|roast|more|some|any|of|eat|like|love|want|is|make|cook|serve|order|bring|buy|with) )beef(?=\\s*(?:tonight|today|again)?\\s*\\??\\s*$)|roasted by (?!\\d|noon)|(?<!\\b(?:the|a|our|of|pot|\\w+'s) )roast(?:s|ing)? (?!(?:the|a|an|some|beef|chicken|turkey|lamb|pork|ham|potato\\w*|veg\\w*|nuts|chestnuts|dinner|be|is|and|or|in|on|at|for|with)\\b)\\w+|poo(?:p\\w*|s)?|banter\\w*|jok\\w+|puns?|prank\\w*|teas(?:e|es|ed|ing)|laugh\\w*|giggl\\w*|swear\\w*|curs(?:e|es|ing)|cuss\\w*|f.?bombs?|politic\\w*|elections?|sing|sings|sang|singing|karaoke|carols|a carol|belts? out|danc\\w+|twerk\\w*|the worm|impersonat\\w*|impressions? of|complain\\w*|rants?|ranting|storms? (?:off|out)|sulk\\w*|huff|tipsy|drunk|hammered|wasted|embarrass\\w*|farts?|farting|burps?|burping|ham(?:s|ming)? it up|temper|roast(?:s|ed|ing)? (?:everyone|everybody|each other|someone|him|her|me|us|them)|rage|trash talk\\w*|insult\\w*|sarcastic|eye ?rolls?|rolls? (?:his|her|their) eyes"),
    likely: wordList("songs?|music|guitar|piano|playlist|mariah carey|angry|mad|grumpy|loud(?:ly|er)?|dramatic\\w*|drama|back in (?:my|our) day|los(?:e|es|ing) (?:it|his mind|her mind|his cool|her cool)|flips? out|freaks? out|mock\\w*|silly|moan\\w*|grumbl\\w*|whin(?:e|es|ing)|groans?|debates?|throws? a fit|slam\\w*"),
    maybe: wordList('trump|trudeau|carney|awkward|convince|dare|imitat\\w*'),
  },
  {
    id: 'sleep', name: 'Sleep',
    sure: wordList("asleep|sleep\\w*|naps?|napp\\w+|snor\\w+|snooz\\w*|doz(?:e|es|ed|ing)|nod(?:s|ded|ding)? off|to bed|bedtime|awake|(?:still|stay\\w*|be|is|are) up (?:past|until|till|after|at)|(?:still|stay\\w*) (?:be )?up|knock(?:s|ed)? out|pass(?:es|ed)? out|w[ao]ke(?:s)?(?: \\w+)? up|waking up|food coma|(?:shut|close|rest)\\w* (?:his|her|their) eyes|crash(?:es|ed)? (?:out|on the (?:sofa|couch|chair|floor|recliner))|jet ?lag\\w*|yawn\\w*|out cold|all.?nighter|siesta|lie.in"),
    likely: wordList('in bed|tired|exhausted|bed|dream\\w*'),
    maybe: wordList('midnight|pillow|blanket|recliner|armchair'),
  },
  {
    id: 'gifts', name: 'Presents and games',
    sure: wordList("presents|(?:a|the|his|her|their|my|our|your|one|every|same|first|last|best|worst|wrong|big|biggest|another) presents?|gifts?|gifted|re.?gift\\w*|press?ies?|unwrap\\w*|wrap(?:s|ped|ping)?|stockings?|santa'?s?|monopoly|scrabble|charades|jenga|uno|poker|chess|catan|bingo|trivia|quiz|dominoes|ludo|carrom|rummy|cards? games?|(?:at|play\\w*|of|deck of) cards|board games?|video ?games?|mario(?: kart)?|xbox|playstation|ps ?5|nintendo|puzzles?|jigsaw|lego|home alone|die hard|the grinch|nba|nfl|nhl|hockey|basketball|football|soccer|cricket|leafs|raptors|lakers|oilers|flames|overtime|gift cards?|remote control(?:led)?"),
    likely: wordList('games?|movies?|films?|netflix|toys?|socks|cheat\\w*|bankrupt|envelopes?|cash|scratch (?:card|ticket)s?|lottery|matches|unbox\\w*|teams?|board|receipt|dice|controller'),
    maybe: wordList('win|wins|winning|won|beats?|(?:lose|loses|losing)(?! (?:his|her|their|my|a|an|the|one)\\b)|score\\w*|cards?|present|opens?|opening|watch\\w*|rounds?|play\\w*|new'),
  },
  {
    id: 'food', name: 'Food and drink',
    sure: wordList("eat|eats|eating|eaten|ate|food|cook\\w*|bak(?:e|es|ed|ing)|turkey|chicken|gravy|stuffing|potato\\w*|sprouts?|cranberr\\w*|salad|soup|bread|biryani|curry|samosas?|naan|rotis?|dal|paneer|pakoras?|gulab jamun|jalebi|chutney|pasta|lasagn[ae]|panettone|tiramisu|pizza|pies?|cakes?|pudding|cookies?|gingerbread|candy|chocolates?|desserts?|trifle|cheese\\w*|snacks?|leftovers|(?:second|third|fourth|extra|another|big|bigger) helpings?|helpings|seconds|thirds|sauce|spicy|wine|beers?|champagne|prosecco|eggnog|whisk\\w+|cocktails?|coffee|chai|scotch|rum|vodka|tequila|gin|margaritas?|(?:do|does|take|takes|a|of) shots?|takeout|take-out|double double|tim horton\\w*|tims|(?:to|from|get|gets|some|a) tim's|timmies|starbucks|mcdonald\\w*|carv(?:e|es|ing)|undercooked|overcooked|burnt|raw|recipe|starters|appeti\\w+|jello|mince|main course|spoons?|forks?|hungry|starving|vegetarian|vegan"),
    likely: wordList('ham|roast|beef|tea|drinks?|drinking|drank|sips?|oven|toast|fridge|plates?|nuts|butter|sugar|salt|pepper|cream|sausages?|bacon|eggs?|fruit|rice|pour\\w*|taste\\w*|chok\\w*|portion|buffet|serv(?:e|es|ed|ing)'),
    maybe: wordList('dinner|lunch|breakfast|brunch|supper|meal|burns?|burned|burning|rolls|kitchen|bottle|bowl|belt|tablecloth|bites?|cups?|hot'),
  },
  {
    id: 'house', name: 'Around the house',
    sure: wordList("broken?|breaks?|breaking|smash\\w*|shatter\\w*|chores?|clean\\w*|tid(?:y|ies|ying)|(?:the|wash\\w*|do|does|doing|dirty) dishes|dishwasher|vacuum\\w*|hoover\\w*|laundry|garbage|trash|recycling|bins?|wi.?fi|internet|power (?:cut|outage|goes?|go)|toilet|sink|leak\\w*|plumb\\w*|fuse|thermostat|furnace|heating|driveway|shovel\\w*|snow\\w*|rain\\w*|temperature|degrees|weather|icy|storm|white christmas|dogs?|cats?|pupp(?:y|ies)|kittens?|pets?|bark\\w*|ladder|light ?bulbs?|(?:tree|fairy|outside|christmas|outdoor) lights|smoke (?:alarm|detector)|errands?|to the (?:shop|store|shops|stores)|grocer\\w*|car (?:start|break|get)\\w*|parking|garage|the heat"),
    likely: wordList("lights?|fix(?:es|ed|ing)?|washing|(?:run|runs|drive|drives|pop|pops|go|goes) out (?:to|for)|shops?|stores?|batter(?:y|ies)|candles?|stain\\w*|remote|keys|vase|glass|ornaments?|baubles?|squirrels?|birds?|fire(?:place)?|doorbell|wind|sun|tv|blocked|clog\\w*|set the table|drive|drives|neighbou?rhood"),
    maybe: wordList('tree|spill\\w*|car|gas|petrol|outside|falls? over|knock\\w*|door|garden|yard|lose|loses|lost|chair|stops? working|goes? out'),
  },
  {
    id: 'people', name: 'Family moments',
    sure: wordList("arriv\\w*|(?<!\\b(?:food|dinner|lunch|brunch|breakfast|supper|turkey|meal|dessert)\\b.*)(?:be|is|are|hour|hours|hr|hrs|minutes|mins|show up|running) late|shows? up|turns? up(?! the\\b)|(?:make|makes|come|comes|get|gets) (?:it )?home|first steps?|crawl\\w*|diapers?|hug\\w*|kiss\\w*|cuddl\\w*|fist.?bump\\w*|high.?fives?|handshakes?|shakes? hands|(?:sit|sits|sitting|sat|seated) (?:\\w+ )?(?:beside|next|with|by|near|between|together|across)|beside|next to each other|photo\\w*|pictures?|pics?|selfies?|face ?tim\\w+|video ?calls?|phone calls?|telephon\\w*|announc\\w*|engaged|engagement|propos(?:e|es|ed|al|ing)|pregnan\\w*|wedding|married|boyfriends?|girlfriends?|bf|gf|compliment\\w*|speech(?:es)?|(?:a|make\\w*|raise\\w*|propos\\w*) (?:a )?toast to|(?:make|makes|making|raise|raises|propose|proposes|give|gives) a toast|stor(?:y|ies)|wear(?:s|ing)?|wore|outfits?|dress|dresses|dressed|sweaters?|jumpers?|pjs?|pajamas|pyjamas|saris?|tracksuit|haircut|goodbye|love you|spills? the tea|gossip\\w*|(?:new|got the|a) job|promotion|introduc\\w*|good news"),
    likely: wordList("leaves?|leaving|call|calls|called|calling|texts?|texting|visit\\w*|guests?|for a walk|(?<!\\b(?:food|dinner|lunch|brunch|breakfast|supper|turkey|meal|dessert)\\b.*)late|matching|hats?|ties?|shirts?|suit|shorts|beard|moustache|hair|news|invite\\w*|baby|date|grades|together|thank\\w*|relatives|holds? hands|first (?:one|person)? ?(?:to arrive|here|at the door)|ask\\w* (?:\\w+ )?(?:about|when|if)|drops? by|walks? through|remember\\w*|forgets? \\w+'?s? name|cousins"),
    maybe: wordList('phone|says?|tells?|talks?|sits?|sitting|speaks?|names?|everyone|family|meets?|cheeks?|lap'),
  },
  { id: 'other', name: 'Everything else' },
]);
/** "Before dinner", "at the table", "while we eat": when or where it happens, not what happens. */
const NOT_THE_TOPIC = [
  /^\s*(?:before|after|during|while|when|once|by|at) [^,?]{3,60},/i,
  /\b(?:before|b4|after|during|until|till|while|whilst|when|once|between|as soon as|throughout)\b[^,?.!]*/gi,
  /\b(?:at|by|around|over|from|off|on|under|near|to|in front of|for) (?:the |our |mom's |grandma's )?(?:christmas |family |dinner |kitchen )?(?:dinner|lunch|breakfast|brunch|supper|table|party|tree|midnight|noon)(?: ?time| table)?\b/gi,
  /\b(?:in|from|into|outside|inside) the (?:kitchen|living room|bathroom|dining room|garden|hallway|car|garage|basement)\b/gi,
];
function parseCategory(value) {
  return CATEGORIES.some((c) => c.id === value) ? value : null;
}
function bestCategory(text) {
  const count = (words) => (text.match(words) || []).length;
  let best = 'other';
  let most = 0;
  for (const c of CATEGORIES) {
    if (!c.sure) continue;
    const points = 3 * count(c.sure) + 2 * count(c.likely) + count(c.maybe);
    if (points > most) {
      best = c.id;
      most = points;
    }
  }
  return best;
}
/** The group that the words of a question point to. */
function guessCategory(question) {
  const full = question.toLowerCase().replace(/[\u2018\u2019]/g, "'");
  const topic = NOT_THE_TOPIC.reduce((text, part) => text.replace(part, ' '), full);
  const found = bestCategory(topic);
  if (found !== 'other') return found;
  // Nothing in the main part. The rest may help, but a mealtime alone says nothing about the question.
  return bestCategory(full.replace(/\b(?:dinner|lunch|breakfast|brunch|supper|meal|midnight|noon|table|party|kitchen)\b/g, ' '));
}
/** The host's choice, or the group that fits the words of the question. */
function categoryOf(m) {
  return parseCategory(m.category) || guessCategory(m.question);
}
/** No words fitted and the host has not chosen: the admin desk asks for a choice. */
function isUnsorted(m) {
  return !parseCategory(m.category) && guessCategory(m.question) === 'other';
}

const DEFAULT_SETTINGS = Object.freeze({
  title: 'Christmas Prediction Market',
  startBalance: 1000,
  liquidity: 150,
  prizePool: 100,
  payoutMode: 'profit', // 'profit' (shared by points won above the start) | 'balance' (shared by all points) | 'places' (top three)
  joinOpen: true,
  questionsOpen: true,
  paused: false, // the host stopped every prediction and cash-out for a while
  tvView: 'auto', // 'auto' | 'board' | 'spotlight' | 'ranks' | 'awards'
  sound: false, // the TV plays a short sound for a bet and for a result
});

const STATIC = Object.freeze({
  '/': ['play.html', 'text/html; charset=utf-8'],
  '/play': ['play.html', 'text/html; charset=utf-8'],
  '/tv': ['tv.html', 'text/html; charset=utf-8'],
  '/admin': ['admin.html', 'text/html; charset=utf-8'],
  '/app.css': ['app.css', 'text/css; charset=utf-8'],
  '/shared.js': ['shared.js', 'text/javascript; charset=utf-8'],
  '/play.js': ['play.js', 'text/javascript; charset=utf-8'],
  '/tv.js': ['tv.js', 'text/javascript; charset=utf-8'],
  '/admin.js': ['admin.js', 'text/javascript; charset=utf-8'],
});

/** A short mark for the page files as they are on the disk now. It changes when a file changes. */
function readBuild() {
  const parts = [];
  for (const name of new Set(Object.values(STATIC).map((entry) => entry[0]))) {
    try {
      const s = fs.statSync(path.join(PUBLIC_DIR, name));
      parts.push(name + ':' + s.size + ':' + Math.round(s.mtimeMs));
    } catch (_) {
      return null; // a file is being replaced: look again later
    }
  }
  return crypto.createHash('sha1').update(parts.join('|')).digest('hex').slice(0, 10);
}
let build = readBuild();
let buildSeen = build;

const SECURITY_HEADERS = Object.freeze({
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; " +
    "connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
});

// ---------------------------------------------------------------- small helpers

class HttpError extends Error {
  /** `reason` is a short code a page can act on, for example 'name_taken'. */
  constructor(status, message, reason) {
    super(message);
    this.status = status;
    this.reason = typeof reason === 'string' ? reason : null;
  }
}

function intInRange(value, lo, hi, fallback) {
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(hi, Math.max(lo, n));
}
function finite(value, fallback) {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}
function clamp(n, lo, hi) {
  return Math.min(hi, Math.max(lo, n));
}
function round2(n) {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}
function floor2(n) {
  return Math.floor(n * 100 + 1e-7) / 100;
}
function floor4(n) {
  return Math.floor(n * 10000 + 1e-7) / 10000;
}
function isObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}
/** Trim, drop control and direction-override characters, collapse spaces, cut to maxLen code points. */
function cleanText(input, maxLen) {
  if (typeof input !== 'string') return '';
  const flat = input
    .slice(0, maxLen * 8)
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return Array.from(flat).slice(0, maxLen).join('').trim();
}
/** The host's own note: like cleanText, but it keeps line breaks. */
function cleanNote(input, maxLen = LIMITS.noteMax) {
  if (typeof input !== 'string') return '';
  const lines = input.slice(0, maxLen * 8).split(/\r\n|\r|\n/).map((line) => cleanText(line, maxLen));
  return Array.from(lines.join('\n').replace(/\n{3,}/g, '\n\n')).slice(0, maxLen).join('').trim();
}
function newId(prefix) {
  return prefix + crypto.randomBytes(4).toString('hex');
}
function newToken() {
  return crypto.randomBytes(24).toString('hex');
}
function makePin() {
  return String(crypto.randomInt(0, 1000000)).padStart(6, '0');
}
/** The short code a player types to get back in after losing their page. */
function makeCode() {
  return String(crypto.randomInt(0, 10000)).padStart(4, '0');
}
function safeEqual(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}
function log(...args) {
  console.log(new Date().toLocaleTimeString(), ...args);
}

// ---------------------------------------------------------------- market maths (LMSR)
// The host is the market maker. Each market starts at 50% with liquidity b.
// A winning share pays 1 point. Worst case the house loses b * ln(2) points per market.

// A question has two sides, yes and no, or a list of names. Then every name is a side ('o0', 'o1', ...),
// one of them wins, and the chances add up to 100%. There the worst case is b * ln(number of names).

function isMany(m) {
  return Array.isArray(m.options);
}
function sidesOf(m) {
  return isMany(m) ? m.options.map((_, i) => 'o' + i) : ['yes', 'no'];
}
/** The words for a side: Omar for 'o3', and null for yes, no and void, which need none. */
function labelOf(m, side) {
  const i = isMany(m) ? sidesOf(m).indexOf(side) : -1;
  return i < 0 ? null : m.options[i];
}
function quantities(m) {
  return isMany(m) ? m.qs : [m.qYes, m.qNo];
}
function addShares(m, side, shares) {
  if (isMany(m)) m.qs[sidesOf(m).indexOf(side)] += shares;
  else if (side === 'yes') m.qYes += shares;
  else m.qNo += shares;
}
function heldOn(pos, side) {
  return finite(side === 'yes' || side === 'no' ? pos[side] : pos.picks && pos.picks[side], 0);
}
function setHeld(pos, side, shares) {
  if (side === 'yes' || side === 'no') pos[side] = shares;
  else pos.picks = { ...pos.picks, [side]: shares };
}
function holdsAny(pos) {
  return pos.yes > 0 || pos.no > 0 || Object.values(pos.picks || {}).some((n) => n > 0);
}

function lmsrCost(qs, b) {
  const m = Math.max(...qs);
  return m + b * Math.log(qs.reduce((sum, q) => sum + Math.exp((q - m) / b), 0));
}
function priceYes(market) {
  const p = 1 / (1 + Math.exp((market.qNo - market.qYes) / market.b));
  return Number.isFinite(p) ? clamp(p, 0, 1) : 0.5;
}
function priceOf(m, side) {
  if (!isMany(m)) return side === 'yes' ? priceYes(m) : 1 - priceYes(m);
  const own = m.qs[sidesOf(m).indexOf(side)];
  const p = 1 / m.qs.reduce((sum, q) => sum + Math.exp((q - own) / m.b), 0);
  return Number.isFinite(p) ? clamp(p, 0, 1) : 0;
}
/** What a position is worth at today's chances. */
function valueOf(m, pos) {
  if (isMany(m)) return sidesOf(m).reduce((sum, side) => sum + heldOn(pos, side) * priceOf(m, side), 0);
  const p = priceYes(m);
  return pos.yes * p + pos.no * (1 - p);
}
/** Shares of `side` that `amount` points buy right now. */
function sharesForAmount(market, side, amount) {
  const qs = quantities(market);
  const at = sidesOf(market).indexOf(side);
  const own = qs[at];
  const other = lmsrCost(qs.filter((_, i) => i !== at), market.b); // all the other sides together
  const target = lmsrCost(qs, market.b) + amount;
  return target + market.b * Math.log1p(-Math.exp((other - target) / market.b)) - own;
}
/** Points returned for selling `shares` of `side` right now. */
function saleValue(market, side, shares) {
  if (!(shares > 0)) return 0;
  const qs = quantities(market);
  const at = sidesOf(market).indexOf(side);
  const v = lmsrCost(qs, market.b) - lmsrCost(qs.map((q, i) => (i === at ? q - shares : q)), market.b);
  return Number.isFinite(v) && v > 0 ? v : 0;
}

// ---------------------------------------------------------------- state

/** @type {{version:number, adminPin:string, settings:any, players:Map<string,any>, markets:Map<string,any>, trades:any[], seq:number}} */
let state = null;
const tokenIndex = new Map(); // token -> player id

function freshState(keep) {
  return {
    version: STATE_VERSION,
    adminPin: (keep && keep.adminPin) || makePin(),
    settings: normalizeSettings(keep && keep.settings),
    players: new Map(),
    markets: new Map(),
    trades: [],
    bigBet: null, // the largest single bet of the day, for the awards
    seq: (keep && finite(keep.seq, 0)) || 0,
    deskNote: '', // the host's notepad: admin desk only
  };
}

function normalizeSettings(raw) {
  const s = isObject(raw) ? raw : {};
  return {
    title: cleanText(s.title, LIMITS.titleMax) || DEFAULT_SETTINGS.title,
    startBalance: clamp(Math.round(finite(s.startBalance, DEFAULT_SETTINGS.startBalance)), 10, 100000),
    liquidity: clamp(Math.round(finite(s.liquidity, DEFAULT_SETTINGS.liquidity)), 10, 10000),
    prizePool: clamp(round2(finite(s.prizePool, DEFAULT_SETTINGS.prizePool)), 0, LIMITS.maxPool),
    payoutMode: PAYOUT_MODES.includes(s.payoutMode) ? s.payoutMode : DEFAULT_SETTINGS.payoutMode,
    joinOpen: s.joinOpen !== false,
    questionsOpen: s.questionsOpen !== false,
    paused: s.paused === true,
    tvView: ['auto', 'board', 'spotlight', 'ranks', 'awards'].includes(s.tvView) ? s.tvView : 'auto',
    sound: s.sound === true,
  };
}

const STATE_VERSION = 3;
const PAYOUT_MODES = Object.freeze(['places', 'profit', 'balance']);
const PLACE_WEIGHTS = Object.freeze([50, 30, 20]); // share of the prize pool for 1st, 2nd and 3rd place
const ID_PLAYER = /^p_[0-9a-f]{8}$/;
const ID_MARKET = /^m_[0-9a-f]{8}$/;
const TOKEN_RE = /^[0-9a-f]{48}$/;
const STATUSES = ['pending', 'rejected', 'open', 'closed', 'resolved'];

/** Rebuild a trusted in-memory state from whatever was on disk. Bad entries are dropped, not fatal. */
function normalizeState(raw) {
  if (!isObject(raw)) throw new Error('state is not an object');
  const out = freshState({ adminPin: /^\d{4,12}$/.test(String(raw.adminPin)) ? String(raw.adminPin) : null, seq: raw.seq });
  out.settings = normalizeSettings(raw.settings);
  out.deskNote = cleanNote(raw.deskNote, LIMITS.deskNoteMax);
  // Games saved before the prize was shared by points won move to that rule once. A later choice in Settings is kept.
  if (finite(raw.version, 1) < 3) out.settings.payoutMode = 'profit';
  if (isObject(raw.bigBet) && finite(raw.bigBet.amount, 0) > 0) {
    out.bigBet = {
      name: cleanText(raw.bigBet.name, LIMITS.nameMax),
      amount: round2(finite(raw.bigBet.amount, 0)),
      side: raw.bigBet.side === 'no' ? 'no' : 'yes',
      label: cleanText(raw.bigBet.label, LIMITS.optionMax) || null,
      question: cleanText(raw.bigBet.question, LIMITS.questionMax),
    };
  }

  for (const p of Array.isArray(raw.players) ? raw.players : []) {
    if (!isObject(p) || !ID_PLAYER.test(p.id) || !TOKEN_RE.test(p.token)) continue;
    const name = cleanText(p.name, LIMITS.nameMax);
    if (!name || out.players.has(p.id)) continue;
    out.players.set(p.id, {
      id: p.id,
      token: p.token,
      name,
      code: /^\d{4}$/.test(String(p.code)) ? String(p.code) : makeCode(),
      balance: round2(finite(p.balance, 0)),
      joinedAt: finite(p.joinedAt, Date.now()),
      rejoinOpen: p.rejoinOpen === true,
    });
  }

  for (const m of Array.isArray(raw.markets) ? raw.markets : []) {
    if (!isObject(m) || !ID_MARKET.test(m.id) || out.markets.has(m.id)) continue;
    const question = cleanText(m.question, LIMITS.questionMax);
    if (!question || !STATUSES.includes(m.status)) continue;
    let options = null;
    if (m.options !== undefined && m.options !== null) {
      try { options = parseOptions(m.options); } catch (_) { continue; }
      if (!Array.isArray(m.qs) || m.qs.length !== options.length || !m.qs.every(Number.isFinite)) continue;
    }
    const sides = sidesOf({ options });
    const positions = new Map();
    if (isObject(m.positions)) {
      for (const [pid, pos] of Object.entries(m.positions)) {
        if (!ID_PLAYER.test(pid) || !isObject(pos)) continue;
        positions.set(pid, {
          yes: Math.max(0, finite(pos.yes, 0)),
          no: Math.max(0, finite(pos.no, 0)),
          spent: Math.max(0, finite(pos.spent, 0)),
          got: Math.max(0, finite(pos.got, 0)),
        });
        if (options) {
          for (const side of sides) {
            const n = heldOn(pos, side);
            if (n > 0) setHeld(positions.get(pid), side, n);
          }
        }
      }
    }
    let payouts = null;
    if (isObject(m.payouts)) {
      payouts = new Map();
      for (const [pid, amt] of Object.entries(m.payouts)) {
        if (ID_PLAYER.test(pid) && Number.isFinite(Number(amt))) payouts.set(pid, round2(Number(amt)));
      }
    }
    const history = [];
    for (const h of Array.isArray(m.history) ? m.history.slice(-LIMITS.historyKept) : []) {
      if (isObject(h) && Number.isFinite(h.t) && Number.isFinite(h.p)) history.push({ t: h.t, p: clamp(h.p, 0, 1) });
    }
    out.markets.set(m.id, {
      id: m.id,
      question,
      status: m.status,
      outcome: m.outcome === 'void' || sides.includes(m.outcome) ? m.outcome : null,
      options,
      qs: options ? m.qs.slice() : null,
      qYes: finite(m.qYes, 0),
      qNo: finite(m.qNo, 0),
      b: clamp(finite(m.b, out.settings.liquidity), 10, 10000),
      volume: Math.max(0, finite(m.volume, 0)),
      createdBy: ID_PLAYER.test(m.createdBy) ? m.createdBy : null,
      createdByName: cleanText(m.createdByName, LIMITS.nameMax) || 'Host',
      createdAt: finite(m.createdAt, Date.now()),
      openedAt: Number.isFinite(m.openedAt) ? m.openedAt : null,
      closesAt: Number.isFinite(m.closesAt) ? m.closesAt : null,
      resolvedAt: Number.isFinite(m.resolvedAt) ? m.resolvedAt : null,
      openBefore: m.openBefore === true,
      highlighted: m.highlighted === true,
      highlightedAt: Number.isFinite(m.highlightedAt) ? m.highlightedAt : null,
      category: parseCategory(m.category),
      note: cleanNote(m.note),
      positions,
      history,
      payouts,
    });
  }

  for (const t of Array.isArray(raw.trades) ? raw.trades.slice(-LIMITS.tradesKept) : []) {
    if (!isObject(t) || !Number.isFinite(t.t)) continue;
    out.trades.push({
      id: finite(t.id, 0),
      t: t.t,
      kind: ['buy', 'sell', 'resolve', 'open'].includes(t.kind) ? t.kind : 'buy',
      name: cleanText(t.name, LIMITS.nameMax),
      marketId: ID_MARKET.test(t.marketId) ? t.marketId : null,
      question: cleanText(t.question, LIMITS.questionMax),
      side: ['yes', 'no', 'void'].includes(t.side) || /^o\d{1,2}$/.test(t.side) ? t.side : null,
      label: cleanText(t.label, LIMITS.optionMax) || null,
      amount: round2(finite(t.amount, 0)),
    });
  }
  return out;
}

function serializeState() {
  return JSON.stringify({
    version: STATE_VERSION,
    savedAt: Date.now(),
    adminPin: state.adminPin,
    settings: state.settings,
    seq: state.seq,
    deskNote: state.deskNote,
    bigBet: state.bigBet,
    players: Array.from(state.players.values()),
    markets: Array.from(state.markets.values()).map((m) => ({
      ...m,
      positions: Object.fromEntries(m.positions),
      payouts: m.payouts ? Object.fromEntries(m.payouts) : null,
    })),
    trades: state.trades,
  });
}

function readStateFile(file) {
  const text = fs.readFileSync(file, 'utf8');
  return normalizeState(JSON.parse(text));
}

function loadState() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  } catch (err) {
    log('Cannot create data folder:', err.message);
  }
  let loaded = null;
  if (fs.existsSync(STATE_FILE)) {
    try {
      loaded = readStateFile(STATE_FILE);
    } catch (err) {
      const aside = path.join(DATA_DIR, `state.corrupt-${Date.now()}.json`);
      log('state.json could not be read (' + err.message + '). Moving it to', path.basename(aside));
      try { fs.renameSync(STATE_FILE, aside); } catch (_) { /* keep going */ }
    }
  }
  if (!loaded && fs.existsSync(BACKUP_FILE)) {
    try {
      loaded = readStateFile(BACKUP_FILE);
      log('Recovered the game from the backup file.');
    } catch (err) {
      log('Backup could not be read either:', err.message);
    }
  }
  state = loaded || freshState(null);
  const envPin = process.env.ADMIN_PIN;
  if (envPin && /^\d{4,12}$/.test(envPin)) state.adminPin = envPin;
  rebuildTokenIndex();
}

function rebuildTokenIndex() {
  tokenIndex.clear();
  for (const p of state.players.values()) tokenIndex.set(p.token, p.id);
}

let saveTimer = null;
let saveFailures = 0;
function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    saveNow();
  }, 150);
}
function saveNow() {
  const tmp = STATE_FILE + '.tmp';
  try {
    fs.writeFileSync(tmp, serializeState());
    fs.renameSync(tmp, STATE_FILE); // atomic on the same disk: a crash never leaves half a file
    saveFailures = 0;
    return true;
  } catch (err) {
    saveFailures += 1;
    log('Save failed (' + err.message + '). The game keeps running from memory.');
    if (saveFailures < 20) setTimeout(scheduleSave, 2000).unref();
    return false;
  }
}
function backupNow() {
  try {
    if (!fs.existsSync(STATE_FILE)) return;
    readStateFile(STATE_FILE); // only keep a backup that loads
    fs.copyFileSync(STATE_FILE, BACKUP_FILE);
  } catch (err) {
    log('Backup skipped:', err.message);
  }
}

/** Call after every change to the game. */
function changed() {
  state.seq += 1;
  scheduleSave();
  scheduleBroadcast();
}

// ---------------------------------------------------------------- network address + QR

function isPrivateV4(addr) {
  return /^10\./.test(addr) || /^192\.168\./.test(addr) || /^172\.(1[6-9]|2\d|3[01])\./.test(addr);
}
function lanAddress() {
  let ifaces;
  try { ifaces = os.networkInterfaces(); } catch (_) { return null; }
  const found = [];
  for (const [name, list] of Object.entries(ifaces || {})) {
    for (const a of list || []) {
      if (!a || a.internal) continue;
      if (!(a.family === 'IPv4' || a.family === 4)) continue;
      if (typeof a.address !== 'string' || a.address.startsWith('169.254.')) continue;
      let score = 0;
      if (/^en\d+$/.test(name)) score += 10;
      if (name === 'en0') score += 5;
      if (isPrivateV4(a.address)) score += 3;
      if (/^(utun|bridge|awdl|llw|vmnet|vbox|docker|tailscale)/.test(name)) score -= 20;
      found.push({ address: a.address, score });
    }
  }
  found.sort((x, y) => y.score - x.score);
  return found.length ? found[0].address : null;
}
function computeJoinUrl() {
  const env = process.env.PUBLIC_URL;
  if (env) {
    try {
      const u = new URL(env);
      if (u.protocol === 'http:' || u.protocol === 'https:') return u.toString();
    } catch (_) { /* fall through to the LAN address */ }
  }
  return `http://${lanAddress() || 'localhost'}:${PORT}/`;
}
let joinUrl = computeJoinUrl();
let qrCache = { url: null, svg: null };

async function qrSvg() {
  if (!QRCode) return null;
  if (qrCache.url === joinUrl && qrCache.svg) return qrCache.svg;
  const svg = await QRCode.toString(joinUrl, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
  qrCache = { url: joinUrl, svg };
  return svg;
}

// ---------------------------------------------------------------- views of the state

function getPlayer(id) {
  return typeof id === 'string' && ID_PLAYER.test(id) ? state.players.get(id) || null : null;
}
function requireMarket(id) {
  const m = typeof id === 'string' && ID_MARKET.test(id) ? state.markets.get(id) : null;
  if (!m) throw new HttpError(404, 'That market no longer exists.');
  return m;
}
function isUnresolvedLive(m) {
  return m.status === 'open' || m.status === 'closed';
}

function marketPublic(m) {
  const pYes = priceYes(m);
  const yesHolders = [];
  const noHolders = [];
  for (const [pid, pos] of m.positions) {
    const pl = state.players.get(pid);
    if (!pl) continue;
    if (pos.yes >= 0.01) yesHolders.push({ name: pl.name, shares: round2(pos.yes) });
    if (pos.no >= 0.01) noHolders.push({ name: pl.name, shares: round2(pos.no) });
  }
  // A question with names: every name with its chance and the people on it.
  const options = !isMany(m) ? null : sidesOf(m).map((side, i) => {
    const holders = [];
    for (const [pid, pos] of m.positions) {
      const pl = state.players.get(pid);
      if (pl && heldOn(pos, side) >= 0.01) holders.push({ name: pl.name, shares: round2(heldOn(pos, side)) });
    }
    holders.sort((a, b) => b.shares - a.shares);
    return {
      id: side, name: m.options[i], p: Math.round(priceOf(m, side) * 10000) / 10000, q: m.qs[i],
      pays: round2(holders.reduce((sum, h) => sum + h.shares, 0)), holders: holders.slice(0, 12),
    };
  });
  yesHolders.sort((a, b) => b.shares - a.shares);
  noHolders.sort((a, b) => b.shares - a.shares);

  let winners = [];
  if (m.status === 'resolved' && m.payouts && m.outcome !== 'void') {
    for (const [pid, amt] of m.payouts) {
      const pl = state.players.get(pid);
      if (pl && amt > 0) winners.push({ name: pl.name, amount: amt });
    }
    winners.sort((a, b) => b.amount - a.amount);
    winners = winners.slice(0, 3);
  }
  // Who gained the most and who lost the most on this market, once it has a yes or no result.
  let best = null;
  let worst = null;
  if (m.status === 'resolved' && m.outcome !== 'void') {
    for (const [pid, pos] of m.positions) {
      const pl = state.players.get(pid);
      if (!pl) continue;
      const net = round2((m.payouts && m.payouts.get(pid) ? m.payouts.get(pid) : 0) + pos.got - pos.spent);
      if (net >= 0.5 && (!best || net > best.net)) best = { name: pl.name, net };
      if (net <= -0.5 && (!worst || net < worst.net)) worst = { name: pl.name, net };
    }
  }

  // Thin the price history so the snapshot stays small.
  const step = Math.max(1, Math.ceil(m.history.length / 80));
  const history = [];
  for (let i = 0; i < m.history.length; i += step) history.push([m.history[i].t, Math.round(m.history[i].p * 1000) / 1000]);
  if (m.history.length) {
    const last = m.history[m.history.length - 1];
    if (!history.length || history[history.length - 1][0] !== last.t) history.push([last.t, Math.round(last.p * 1000) / 1000]);
  }

  return {
    id: m.id,
    question: m.question,
    category: categoryOf(m),
    status: m.status,
    outcome: m.outcome,
    outcomeName: labelOf(m, m.outcome),
    options,
    pYes: Math.round(pYes * 10000) / 10000,
    qYes: m.qYes,
    qNo: m.qNo,
    b: m.b,
    volume: round2(m.volume),
    traders: m.positions.size,
    highlighted: m.highlighted,
    highlightedAt: m.highlightedAt,
    closesAt: m.closesAt,
    openedAt: m.openedAt,
    resolvedAt: m.resolvedAt,
    createdByName: m.createdByName,
    yesHolders: yesHolders.slice(0, 12),
    noHolders: noHolders.slice(0, 12),
    winners,
    best,
    worst,
    history,
  };
}

/** Cents for each prize place (1st, 2nd, 3rd). The cents add up to the pool exactly. */
function prizeLadderCents(poolCents, places) {
  const n = clamp(Math.floor(finite(places, 0)), 0, PLACE_WEIGHTS.length);
  if (!(poolCents > 0) || n < 1) return [];
  const weights = PLACE_WEIGHTS.slice(0, n);
  const total = weights.reduce((sum, w) => sum + w, 0);
  const out = [];
  const parts = [];
  let used = 0;
  weights.forEach((w, i) => {
    const exact = (w / total) * poolCents;
    out.push(Math.floor(exact));
    used += out[i];
    parts.push([exact - out[i], i]);
  });
  parts.sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (let i = 0, left = poolCents - used; i < parts.length && left > 0; i += 1, left -= 1) out[parts[i][1]] += 1;
  return out;
}

function poolCentsNow() {
  return Math.round(clamp(finite(state.settings.prizePool, 0), 0, LIMITS.maxPool) * 100);
}

/**
 * Everyone in order, with points (play balance + open bets at today's price, as a whole number),
 * place, and share of the prize pool. People see whole points, so whole points decide the order
 * and the ties: equal points share a place and share the prizes for the places they cover.
 */
function leaderboardRows() {
  const rows = [];
  const byId = new Map();
  for (const pl of state.players.values()) {
    const row = { id: pl.id, name: pl.name, balance: round2(pl.balance), netWorth: 0, points: 0, won: 0, place: 0, payout: 0, held: 0 };
    rows.push(row);
    byId.set(pl.id, row);
  }
  for (const m of state.markets.values()) {
    if (!isUnresolvedLive(m)) continue;
    for (const [pid, pos] of m.positions) {
      const row = byId.get(pid);
      if (row) row.held += valueOf(m, pos);
    }
  }
  for (const r of rows) {
    r.netWorth = round2(r.balance + r.held);
    r.points = Math.round(r.netWorth);
    r.won = r.points - state.settings.startBalance; // below zero when the player is behind
    delete r.held;
  }
  rows.sort((a, b) => b.points - a.points || a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1));
  rows.forEach((r, i) => {
    r.place = i > 0 && rows[i - 1].points === r.points ? rows[i - 1].place : i + 1;
  });

  const poolCents = poolCentsNow();
  if (!(poolCents > 0) || !rows.length) return rows;

  if (state.settings.payoutMode === 'places') {
    const ladder = prizeLadderCents(poolCents, rows.length);
    for (let i = 0; i < rows.length;) {
      let j = i;
      while (j < rows.length && rows[j].points === rows[i].points) j += 1;
      let groupCents = 0;
      for (let k = i; k < j && k < ladder.length; k += 1) groupCents += ladder[k];
      const each = Math.floor(groupCents / (j - i));
      let spare = groupCents - each * (j - i); // odd cents go to the first names in the tie
      for (let k = i; k < j; k += 1) {
        rows[k].payout = (each + (spare > 0 ? 1 : 0)) / 100;
        if (spare > 0) spare -= 1;
      }
      i = j;
    }
    return rows;
  }

  // 'profit' and 'balance': a share of the pool in proportion to the points.
  const start = state.settings.startBalance;
  const scores = rows.map((r) => (state.settings.payoutMode === 'profit' ? Math.max(0, r.netWorth - start) : Math.max(0, r.netWorth)));
  const total = scores.reduce((sum, x) => sum + x, 0);
  if (total > 0) {
    // Largest-remainder split so the cents add up to the pool exactly.
    let used = 0;
    const cents = [];
    const parts = [];
    rows.forEach((r, i) => {
      const exact = (scores[i] / total) * poolCents;
      cents.push(Math.floor(exact));
      used += cents[i];
      parts.push([exact - cents[i], i]);
    });
    parts.sort((a, b) => b[0] - a[0] || a[1] - b[1]);
    for (let i = 0, left = poolCents - used; i < parts.length && left > 0; i += 1, left -= 1) cents[parts[i][1]] += 1;
    rows.forEach((r, i) => { r.payout = cents[i] / 100; });
  }
  return rows;
}

function publicSnapshot() {
  const markets = [];
  let pendingCount = 0;
  for (const m of state.markets.values()) {
    if (m.status === 'pending') pendingCount += 1;
    if (m.status === 'pending' || m.status === 'rejected') continue;
    markets.push(marketPublic(m));
  }
  markets.sort((a, b) => (a.openedAt || 0) - (b.openedAt || 0));
  // The latest few bets on each market, for the market page on the phone.
  const recent = new Map();
  for (let i = state.trades.length - 1; i >= 0; i -= 1) {
    const t = state.trades[i];
    if (!t.marketId || (t.kind !== 'buy' && t.kind !== 'sell')) continue;
    let list = recent.get(t.marketId);
    if (!list) {
      list = [];
      recent.set(t.marketId, list);
    }
    if (list.length < 6) list.push({ t: t.t, kind: t.kind, name: t.name, side: t.side, label: t.label || null, amount: t.amount });
  }
  for (const m of markets) m.recent = recent.get(m.id) || [];
  const s = state.settings;
  return {
    now: Date.now(),
    boot: BOOT_ID,
    build, // open screens load themselves again when this changes
    seq: state.seq,
    title: s.title,
    joinUrl,
    hasQr: !!QRCode,
    categories: CATEGORIES.map((c) => ({ id: c.id, name: c.name })),
    joinOpen: s.joinOpen,
    questionsOpen: s.questionsOpen,
    paused: s.paused,
    tvView: s.tvView,
    prizePool: s.prizePool,
    payoutMode: s.payoutMode,
    // Dollars for 1st, 2nd and 3rd place. Empty when the prize is split another way.
    prizes: s.payoutMode === 'places' ? prizeLadderCents(poolCentsNow(), PLACE_WEIGHTS.length).map((c) => c / 100) : [],
    startBalance: s.startBalance,
    pendingCount,
    markets,
    leaderboard: leaderboardRows().map((r) => ({ id: r.id, name: r.name, netWorth: r.netWorth, points: r.points, won: r.won, place: r.place, payout: r.payout })),
    trades: state.trades.slice(-15),
    sound: s.sound,
    awards: s.tvView === 'awards' ? awards() : null,
  };
}

/** End-of-day awards for the TV. An award with nobody to give it to is null. */
function awards() {
  const rows = leaderboardRows();
  const top = rows.length && rows[0].won > 0 ? rows[0] : null;
  let worstCall = null;
  const asked = new Map();
  for (const m of state.markets.values()) {
    if (m.status === 'open' || m.status === 'closed' || m.status === 'resolved') {
      const who = m.createdBy && state.players.get(m.createdBy);
      if (who) asked.set(who.name, (asked.get(who.name) || 0) + 1);
    }
    if (m.status !== 'resolved' || m.outcome === 'void') continue;
    for (const [pid, pos] of m.positions) {
      const pl = state.players.get(pid);
      if (!pl) continue;
      const net = round2((m.payouts && m.payouts.get(pid) ? m.payouts.get(pid) : 0) + pos.got - pos.spent);
      if (net <= -0.5 && (!worstCall || net < -worstCall.lost)) worstCall = { name: pl.name, lost: -net, question: m.question };
    }
  }
  let mostQuestions = null;
  for (const [name, count] of asked) {
    if (!mostQuestions || count > mostQuestions.count) mostQuestions = { name, count };
  }
  return {
    bestTrader: top ? { name: top.name, won: top.won, payout: top.payout } : null,
    worstCall,
    biggestBet: state.bigBet && state.bigBet.amount > 0 ? { ...state.bigBet, side: state.bigBet.label || state.bigBet.side } : null,
    mostQuestions,
  };
}

function mePayload(pl) {
  const positions = [];
  const questions = [];
  let held = 0;
  for (const m of state.markets.values()) {
    if (m.createdBy === pl.id && (m.status === 'pending' || m.status === 'rejected')) {
      questions.push({ id: m.id, question: m.question, status: m.status });
    }
    const pos = m.positions.get(pl.id);
    if (!pos) continue;
    const live = isUnresolvedLive(m);
    if (live) held += valueOf(m, pos);
    positions.push({
      marketId: m.id,
      yes: floor4(pos.yes),
      no: floor4(pos.no),
      spent: round2(pos.spent),
      got: round2(pos.got),
      cashYes: live ? floor2(saleValue(m, 'yes', pos.yes)) : 0,
      cashNo: live ? floor2(saleValue(m, 'no', pos.no)) : 0,
      picks: !isMany(m) ? null : sidesOf(m).filter((side) => heldOn(pos, side) > 0).map((side) => ({
        id: side, shares: floor4(heldOn(pos, side)), cash: live ? floor2(saleValue(m, side, heldOn(pos, side))) : 0,
      })),
      payout: m.payouts && m.payouts.has(pl.id) ? m.payouts.get(pl.id) : null,
    });
  }
  return {
    id: pl.id,
    name: pl.name,
    code: pl.code,
    balance: round2(pl.balance),
    netWorth: round2(pl.balance + held),
    positions,
    questions,
  };
}

/** What one player has on every question that is not settled yet, the most points first. For the host only. */
function holdingsOf(pl) {
  const rows = [];
  for (const m of state.markets.values()) {
    const pos = m.positions.get(pl.id);
    if (!pos || !isUnresolvedLive(m) || !holdsAny(pos)) continue;
    const picks = !isMany(m) ? null : sidesOf(m).filter((side) => heldOn(pos, side) > 0).map((side) => ({ name: labelOf(m, side), pays: round2(heldOn(pos, side)) }));
    rows.push({ marketId: m.id, paysYes: round2(pos.yes), paysNo: round2(pos.no), picks, inPlay: round2(Math.max(0, pos.spent - pos.got)) });
  }
  return rows.sort((a, b) => b.inPlay - a.inPlay);
}

/** What only the host sees about a market: the note, the points on it now, and the points each answer pays out. */
function hostOnly(m) {
  let paysYes = 0;
  let paysNo = 0;
  let inPlay = 0;   // points still on the question: cashed-out points and removed players do not count
  let holders = 0;
  for (const [pid, pos] of m.positions) {
    if (!state.players.has(pid) || !holdsAny(pos)) continue;
    holders += 1;
    inPlay += Math.max(0, pos.spent - pos.got);
    paysYes += pos.yes;
    paysNo += pos.no;
  }
  return { note: m.note, openBefore: m.openBefore, unsorted: isUnsorted(m), paysYes: round2(paysYes), paysNo: round2(paysNo), inPlay: round2(inPlay), holders };
}

/**
 * The best trades and traders so far, for the host. One trade is all that one player did on one question.
 * It counts when it is finished: the question is settled, or the player has cashed out completely.
 * A question that was called off gave everything back, so it does not count.
 */
function bestSoFar() {
  const trades = [];
  const traders = new Map();
  for (const pl of state.players.values()) traders.set(pl.id, { name: pl.name, made: 0, right: 0, answered: 0, open: 0 });
  for (const m of state.markets.values()) {
    const settled = m.status === 'resolved';
    if ((!settled && !isUnresolvedLive(m)) || (settled && !m.outcome)) continue;
    for (const [pid, pos] of m.positions) {
      const row = traders.get(pid);
      if (!row || !(pos.spent > 0)) continue;
      const held = sidesOf(m).filter((side) => heldOn(pos, side) >= 0.01);
      if (!settled && held.length) {
        row.open += 1;
        continue;
      }
      const back = round2(pos.got + (settled ? finite(m.payouts && m.payouts.get(pid), 0) : 0));
      const made = round2(back - pos.spent);
      row.made = round2(row.made + made);
      const right = settled && held.includes(m.outcome);
      if (settled && m.outcome !== 'void' && held.length) {
        row.answered += 1;
        if (held.every((side) => side === m.outcome || heldOn(pos, m.outcome) > heldOn(pos, side))) row.right += right ? 1 : 0;
      }
      if (made >= 1) trades.push({ marketId: m.id, question: m.question, name: row.name, side: right ? labelOf(m, m.outcome) || m.outcome : null, used: round2(pos.spent), back, made });
    }
  }
  trades.sort((a, b) => b.made - a.made);
  return {
    trades: trades.slice(0, 20),
    traders: Array.from(traders.values()).filter((r) => r.made !== 0 || r.answered > 0 || r.open > 0).sort((a, b) => b.made - a.made || a.name.localeCompare(b.name)),
  };
}

function adminSnapshot() {
  const pub = publicSnapshot();
  const pending = [];
  const rejected = [];
  for (const m of state.markets.values()) {
    const row = { id: m.id, question: m.question, category: categoryOf(m), unsorted: isUnsorted(m), note: m.note, createdByName: m.createdByName, createdAt: m.createdAt };
    if (m.status === 'pending') pending.push(row);
    else if (m.status === 'rejected') rejected.push(row);
  }
  pending.sort((a, b) => a.createdAt - b.createdAt);
  rejected.sort((a, b) => b.createdAt - a.createdAt);
  const rows = leaderboardRows();
  const players = rows.map((r) => {
    const pl = state.players.get(r.id);
    return { ...r, code: pl ? pl.code : '', rejoinOpen: !!(pl && pl.rejoinOpen), joinedAt: pl ? pl.joinedAt : 0, holdings: pl ? holdingsOf(pl) : [] };
  });
  return {
    ...pub,
    markets: pub.markets.map((m) => ({ ...m, ...hostOnly(state.markets.get(m.id)) })),
    deskNote: state.deskNote,
    settings: state.settings,
    pending,
    rejected: rejected.slice(0, 20),
    players,
    best: bestSoFar(),
    unresolvedCount: pub.markets.filter((m) => m.status === 'open' || m.status === 'closed').length,
    setup: setupCheck(),
    startersLeft: STARTERS.filter((q) => !questionExists(q)).length,
    limits: { maxPool: LIMITS.maxPool, questionMax: LIMITS.questionMax, optionMax: LIMITS.optionMax, optionsMin: LIMITS.optionsMin, optionsMax: LIMITS.optionsMax },
  };
}

// ---------------------------------------------------------------- game actions

function pushFeed(entry) {
  state.trades.push({ id: state.seq + 1, t: Date.now(), ...entry });
  if (state.trades.length > LIMITS.tradesKept) state.trades.splice(0, state.trades.length - LIMITS.tradesKept);
}
function pushHistory(m) {
  if (isMany(m)) return; // the line on the chart is the chance of yes
  m.history.push({ t: Date.now(), p: priceYes(m) });
  if (m.history.length > LIMITS.historyKept) m.history.splice(0, m.history.length - LIMITS.historyKept);
}
function parseSide(v, m) {
  if (typeof v === 'string' && sidesOf(m).includes(v)) return v;
  throw new HttpError(400, isMany(m) ? 'Pick a name from the list.' : 'Pick yes or no.');
}
function ensureTradable(m) {
  if (m.status === 'open' && m.closesAt && Date.now() >= m.closesAt) m.status = 'closed';
  if (m.status !== 'open') throw new HttpError(409, 'Predictions on this market are closed.');
  if (state.settings.paused) throw new HttpError(409, 'Predictions are paused. The host will start them again.', 'paused');
}
function positionOf(m, pl) {
  let pos = m.positions.get(pl.id);
  if (!pos) {
    pos = { yes: 0, no: 0, spent: 0, got: 0 };
    m.positions.set(pl.id, pos);
  }
  return pos;
}

function actionJoin(req, body) {
  const existing = playerFromReq(req);
  if (existing) return { player: existing, token: existing.token };
  const name = cleanText(body.name, LIMITS.nameMax);
  if (!name) throw new HttpError(400, 'Type your name first.');
  const lower = name.toLowerCase();
  for (const pl of state.players.values()) {
    if (pl.name.toLowerCase() !== lower) continue;
    if (pl.rejoinOpen) {
      tokenIndex.delete(pl.token);
      pl.token = newToken();
      pl.rejoinOpen = false;
      tokenIndex.set(pl.token, pl.id);
      changed();
      return { player: pl, token: pl.token };
    }
    throw new HttpError(409, 'That name is taken. If it is you, tap "I already joined" and type your code.', 'name_taken');
  }
  if (!state.settings.joinOpen) throw new HttpError(403, 'The host has closed joining.');
  if (state.players.size >= LIMITS.players) throw new HttpError(403, 'The market is full.');
  const pl = {
    id: newId('p_'),
    token: newToken(),
    code: makeCode(),
    name,
    balance: state.settings.startBalance,
    joinedAt: Date.now(),
    rejoinOpen: false,
  };
  while (state.players.has(pl.id)) pl.id = newId('p_');
  state.players.set(pl.id, pl);
  tokenIndex.set(pl.token, pl.id);
  changed();
  log('Joined:', name);
  return { player: pl, token: pl.token };
}

const codeFailures = new Map(); // ip -> { count, resetAt }
/** A player who lost their page gets back in with their name and their 4-digit code. */
function actionRejoin(req, body) {
  const ip = clientIp(req);
  const now = Date.now();
  let f = codeFailures.get(ip);
  if (f && now > f.resetAt) {
    codeFailures.delete(ip);
    f = null;
  }
  if (f && f.count >= 8) throw new HttpError(429, 'Too many wrong codes. Wait five minutes, or ask the host.');
  const name = cleanText(body.name, LIMITS.nameMax).toLowerCase();
  const code = typeof body.code === 'string' ? body.code.trim() : '';
  let found = null;
  for (const pl of state.players.values()) {
    if (pl.name.toLowerCase() === name) found = pl;
  }
  if (!found || !/^\d{4}$/.test(code) || !safeEqual(code, found.code)) {
    if (!f) {
      f = { count: 0, resetAt: now + 5 * 60 * 1000 };
      codeFailures.set(ip, f);
    }
    f.count += 1;
    throw new HttpError(401, 'That name and code do not match. The host can read your code to you.');
  }
  tokenIndex.delete(found.token);
  found.token = newToken();
  found.rejoinOpen = false;
  tokenIndex.set(found.token, found.id);
  changed();
  log('Back in:', found.name);
  return { player: found, token: found.token };
}

function actionAsk(pl, body) {
  if (!state.settings.questionsOpen) throw new HttpError(403, 'The host is not taking new questions right now.');
  const question = cleanText(body.question, LIMITS.questionMax);
  if (Array.from(question).length < LIMITS.questionMin) throw new HttpError(400, 'Write a full question.');
  if (state.markets.size >= LIMITS.markets) throw new HttpError(403, 'There are too many markets already.');
  const lower = question.toLowerCase();
  let mine = 0;
  for (const m of state.markets.values()) {
    if (m.status === 'pending' && m.createdBy === pl.id) mine += 1;
    if ((m.status === 'pending' || isUnresolvedLive(m)) && m.question.toLowerCase() === lower) {
      throw new HttpError(409, 'Someone already asked that.');
    }
  }
  if (mine >= LIMITS.pendingPerPlayer) throw new HttpError(429, 'You have enough questions waiting. Let the host catch up.');
  const m = newMarket(question, pl.id, pl.name, 'pending');
  state.markets.set(m.id, m);
  changed();
  return m;
}

function newMarket(question, createdBy, createdByName, status) {
  let id = newId('m_');
  while (state.markets.has(id)) id = newId('m_');
  return {
    id,
    question,
    status,
    outcome: null,
    options: null, // the names to pick from, or null for a yes or no question
    qs: null,
    qYes: 0,
    qNo: 0,
    b: state.settings.liquidity,
    volume: 0,
    createdBy,
    createdByName,
    createdAt: Date.now(),
    openedAt: null,
    closesAt: null,
    resolvedAt: null,
    openBefore: false, // settled while people could still predict, so an undo opens it again
    highlighted: false,
    highlightedAt: null,
    category: null, // null: chosen from the words of the question
    note: '', // for the host only: it goes in adminSnapshot, never in publicSnapshot
    positions: new Map(),
    history: [],
    payouts: null,
  };
}

function openMarket(m) {
  m.status = 'open';
  m.openedAt = Date.now();
  m.b = state.settings.liquidity;
  m.qYes = 0;
  m.qNo = 0;
  m.qs = isMany(m) ? m.options.map(() => 0) : null;
  m.history = isMany(m) ? [] : [{ t: m.openedAt, p: 0.5 }];
  pushFeed({ kind: 'open', name: m.createdByName, marketId: m.id, question: m.question, side: null, amount: 0 });
}

const doneRequests = new Map(); // player id -> Map(request key -> result)
/**
 * A phone on weak Wi-Fi can send the same bet twice (a double tap, or a retry after a timeout).
 * Each bet carries a key; a key that was already handled returns the first result and does nothing.
 */
function onceOnly(pl, body, run) {
  const key = typeof body.key === 'string' && /^[a-z0-9]{8,40}$/.test(body.key) ? body.key : null;
  if (!key) return run();
  let seen = doneRequests.get(pl.id);
  if (seen && seen.has(key)) return { ...seen.get(key), repeated: true };
  const result = run();
  if (!seen) {
    seen = new Map();
    doneRequests.set(pl.id, seen);
  }
  seen.set(key, result);
  if (seen.size > 30) seen.delete(seen.keys().next().value);
  return result;
}

function actionBuy(pl, body) {
  const m = requireMarket(body.marketId);
  const side = parseSide(body.side, m);
  const amount = Math.floor(finite(body.amount, NaN));
  if (!Number.isFinite(amount) || amount < 1) throw new HttpError(400, 'Use at least 1 point.');
  if (amount > LIMITS.maxBet) throw new HttpError(400, 'That is too many points.');
  ensureTradable(m);
  if (amount > pl.balance + 1e-9) throw new HttpError(400, 'You do not have that many points.');
  const shares = floor4(sharesForAmount(m, side, amount));
  if (!Number.isFinite(shares) || shares <= 0) throw new HttpError(409, 'That prediction cannot be made right now. Try fewer points.');

  pl.balance = round2(pl.balance - amount);
  addShares(m, side, shares);
  const pos = positionOf(m, pl);
  setHeld(pos, side, heldOn(pos, side) + shares);
  const label = labelOf(m, side);
  pos.spent = round2(pos.spent + amount);
  m.volume = round2(m.volume + amount);
  pushHistory(m);
  pushFeed({ kind: 'buy', name: pl.name, marketId: m.id, question: m.question, side, label, amount });
  if (!state.bigBet || amount > state.bigBet.amount) state.bigBet = { name: pl.name, amount, side, label, question: m.question };
  changed();
  return { shares };
}

/** How much of a prediction to cash out: 1 is all of it, and that is also what a page without the choice means. */
function parsePart(value) {
  if (value === undefined || value === null) return 1;
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > 1) throw new HttpError(400, 'Pick how much you want to cash out.');
  return value;
}

function actionSell(pl, body) {
  const m = requireMarket(body.marketId);
  const side = parseSide(body.side, m);
  ensureTradable(m);
  const pos = m.positions.get(pl.id);
  const held = pos ? heldOn(pos, side) : 0;
  if (!(held >= 0.0001)) throw new HttpError(400, 'You have nothing to cash out on that side.');
  const all = floor2(saleValue(m, side, held));
  const typed = body.points !== undefined && body.points !== null; // the player typed how many points to get
  if (typed && body.part !== undefined && body.part !== null) throw new HttpError(400, 'Pick a part or type an amount, not both.');
  let shares = held;
  let limit = all;
  if (typed) {
    limit = typeof body.points === 'number' && Number.isFinite(body.points) ? floor2(body.points) : 0;
    if (limit < 1) throw new HttpError(400, 'Type at least 1 point.');
    if (limit >= all + 1) throw new HttpError(400, `You can get ${Math.round(all)} points at most right now.`);
    if (limit < all) shares = Math.min(held, Math.ceil(-sharesForAmount(m, side, -limit) * 10000) / 10000);
    if (!(shares > 0)) throw new HttpError(409, 'That cannot be cashed out right now. Try another amount.');
  } else {
    const part = parsePart(body.part);
    if (part < 1) shares = floor4(held * part);
  }
  if (held - shares < 0.01) shares = held; // never leave crumbs that no page shows
  const proceeds = shares === held ? all : Math.min(limit, floor2(saleValue(m, side, shares)));
  if (shares < held && proceeds < 0.01) throw new HttpError(400, 'That part is too small. Cash out all of it.');
  addShares(m, side, -shares);
  setHeld(pos, side, shares === held ? 0 : held - shares);
  pos.got = round2(pos.got + proceeds);
  pl.balance = round2(pl.balance + proceeds);
  m.volume = round2(m.volume + proceeds);
  pushHistory(m);
  pushFeed({ kind: 'sell', name: pl.name, marketId: m.id, question: m.question, side, label: labelOf(m, side), amount: proceeds });
  changed();
  return { proceeds, left: floor4(heldOn(pos, side)) };
}

function parseClosesAt(value) {
  if (value === null || value === undefined || value === '' || value === 0) return null;
  const t = Math.floor(finite(value, NaN));
  const now = Date.now();
  if (!Number.isFinite(t) || t <= now + 5000) throw new HttpError(400, 'Pick a closing time in the future.');
  if (t > now + LIMITS.closeHorizonMs) throw new HttpError(400, 'That closing time is too far away.');
  return t;
}
function parseQuestion(value) {
  const q = cleanText(value, LIMITS.questionMax);
  if (Array.from(q).length < LIMITS.questionMin) throw new HttpError(400, 'The question is too short.');
  return q;
}

/** The names people can pick from, or null: then it is a yes or no question. */
function parseOptions(value) {
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value)) throw new HttpError(400, 'The list of names is not right.');
  const names = value.map((name) => cleanText(name, LIMITS.optionMax)).filter(Boolean);
  if (names.length < LIMITS.optionsMin) throw new HttpError(400, 'Add at least two names.');
  if (names.length > LIMITS.optionsMax) throw new HttpError(400, `Use ${LIMITS.optionsMax} names at most.`);
  const seen = new Set();
  for (const name of names) {
    if (seen.has(name.toLowerCase())) throw new HttpError(400, name + ' is on the list twice.');
    seen.add(name.toLowerCase());
  }
  return names;
}

/** Questions the host can load into the queue with one tap. A blank must get a name before it goes live. */
const STARTERS = Object.freeze([
  'Will ___ have a meltdown before dinner?',
  'Will ___ fall asleep on the couch before 8pm?',
  'Will dinner be on the table on time?',
  'Will anyone bring up politics at the table?',
  'Will ___ cry while opening a present?',
  'Will something get broken today?',
  'Will ___ take a second helping of dessert?',
  'Will anyone still be awake at midnight?',
]);
function questionExists(question) {
  const lower = question.toLowerCase();
  for (const m of state.markets.values()) {
    if (m.status !== 'rejected' && m.question.toLowerCase() === lower) return true;
  }
  return false;
}
function noBlank(question) {
  if (question.indexOf('___') >= 0) throw new HttpError(400, 'Replace the blank with a name first.');
  return question;
}

function parseOutcome(input, m) {
  if (input !== 'void' && !sidesOf(m).includes(input)) throw new HttpError(400, isMany(m) ? 'Pick a name from the list.' : 'Pick yes, no or void.');
  return input;
}
/** Pay the winners, or give everybody their points back when the market is called off. */
function settle(m, outcome) {
  const payouts = new Map();
  for (const [pid, pos] of m.positions) {
    const pl = state.players.get(pid);
    if (!pl) continue;
    const amount = outcome === 'void' ? Math.max(0, round2(pos.spent - pos.got)) : round2(heldOn(pos, outcome));
    if (!(amount > 0)) continue;
    pl.balance = round2(pl.balance + amount);
    payouts.set(pid, amount);
  }
  m.payouts = payouts;
  m.outcome = outcome;
  m.status = 'resolved';
  m.resolvedAt = Date.now();
  m.highlighted = false;
  m.highlightedAt = null;
  pushFeed({ kind: 'resolve', name: 'Host', marketId: m.id, question: m.question, side: outcome, label: labelOf(m, outcome), amount: 0 });
}
/** Exactly what was paid goes back. A balance can fall below zero when the points were used again already. */
function takeBackPayouts(m) {
  for (const [pid, amount] of m.payouts || []) {
    const pl = state.players.get(pid);
    if (pl) pl.balance = round2(pl.balance - amount);
  }
  m.payouts = null;
}

function adminMarket(body) {
  const action = String(body.action || '');

  if (action === 'starters') {
    let added = 0;
    for (const q of STARTERS) {
      if (state.markets.size >= LIMITS.markets) break;
      if (questionExists(q)) continue;
      const m = newMarket(q, null, 'Host', 'pending');
      m.createdAt = Date.now() + added; // keeps the list order in the queue
      state.markets.set(m.id, m);
      added += 1;
    }
    if (added) changed();
    return;
  }

  if (action === 'create') {
    if (state.markets.size >= LIMITS.markets) throw new HttpError(403, 'There are too many markets already.');
    const m = newMarket(noBlank(parseQuestion(body.question)), null, 'Host', 'pending');
    m.options = parseOptions(body.options);
    m.closesAt = parseClosesAt(body.closesAt);
    state.markets.set(m.id, m);
    openMarket(m);
    changed();
    return;
  }

  if (action === 'desk-note') {
    state.deskNote = cleanNote(body.note, LIMITS.deskNoteMax);
    scheduleSave();
    return;
  }

  const m = requireMarket(body.id);
  switch (action) {
    case 'approve': {
      if (m.status !== 'pending' && m.status !== 'rejected') throw new HttpError(409, 'That question is already live.');
      const text = noBlank(body.question !== undefined ? parseQuestion(body.question) : m.question);
      const closesAt = parseClosesAt(body.closesAt);
      m.options = parseOptions(body.options);
      m.question = text;
      m.closesAt = closesAt;
      openMarket(m);
      break;
    }
    case 'note': {
      m.note = cleanNote(body.note);
      scheduleSave();
      return; // nothing to tell the phones or the TV
    }
    case 'category': {
      const category = parseCategory(body.category);
      if (!category) throw new HttpError(400, 'Pick a category from the list.');
      m.category = category;
      break;
    }
    case 'reject': {
      if (m.status !== 'pending') throw new HttpError(409, 'Only waiting questions can be rejected.');
      m.status = 'rejected';
      break;
    }
    case 'edit': {
      if (m.status === 'resolved') throw new HttpError(409, 'That market is already resolved.');
      if (body.question !== undefined) m.question = noBlank(parseQuestion(body.question));
      if (body.closesAt !== undefined) m.closesAt = parseClosesAt(body.closesAt);
      break;
    }
    case 'close': {
      if (m.status !== 'open') throw new HttpError(409, 'That market is not open.');
      m.status = 'closed';
      break;
    }
    case 'reopen': {
      if (m.status !== 'closed') throw new HttpError(409, 'That market is not closed.');
      m.status = 'open';
      if (m.closesAt && m.closesAt <= Date.now()) m.closesAt = null;
      break;
    }
    case 'highlight': {
      if (!isUnresolvedLive(m)) throw new HttpError(409, 'Only live markets can be featured.');
      m.highlighted = body.on === true;
      m.highlightedAt = m.highlighted ? Date.now() : null;
      break;
    }
    case 'resolve': {
      if (!isUnresolvedLive(m)) throw new HttpError(409, 'That market cannot be resolved.');
      const outcome = parseOutcome(body.outcome, m);
      m.openBefore = m.status === 'open';
      settle(m, outcome);
      log('Resolved', (labelOf(m, outcome) || outcome.toUpperCase()) + ':', m.question);
      break;
    }
    case 'change-result': { // the wrong answer was settled: take the points back and pay the right side, in one step
      if (m.status !== 'resolved') throw new HttpError(409, 'That market is not resolved.');
      const outcome = parseOutcome(body.outcome, m);
      if (outcome === m.outcome) throw new HttpError(409, 'That is already the answer.');
      takeBackPayouts(m);
      settle(m, outcome);
      log('Result changed to', (labelOf(m, outcome) || outcome.toUpperCase()) + ':', m.question);
      break;
    }
    case 'unresolve': { // settled too early: everything goes back to how it was before
      if (m.status !== 'resolved') throw new HttpError(409, 'That market is not resolved.');
      takeBackPayouts(m);
      m.outcome = null;
      m.resolvedAt = null;
      m.status = m.openBefore && !(m.closesAt && m.closesAt <= Date.now()) ? 'open' : 'closed';
      m.openBefore = false;
      log('Result undone:', m.question);
      break;
    }
    case 'delete': {
      const safe = m.status === 'pending' || m.status === 'rejected' || m.status === 'resolved' || m.volume === 0;
      if (!safe) throw new HttpError(409, 'People have predictions on this. Call it off first, then remove it.');
      state.markets.delete(m.id);
      break;
    }
    default:
      throw new HttpError(400, 'Unknown action.');
  }
  changed();
}

function adminPlayer(body) {
  const pl = getPlayer(body.id);
  if (!pl) throw new HttpError(404, 'That player no longer exists.');
  switch (String(body.action || '')) {
    case 'adjust': {
      const delta = round2(finite(body.delta, NaN));
      if (!Number.isFinite(delta) || delta === 0 || Math.abs(delta) > 100000) throw new HttpError(400, 'Enter an amount.');
      pl.balance = round2(pl.balance + delta);
      break;
    }
    case 'rejoin': {
      pl.rejoinOpen = body.on !== false;
      break;
    }
    case 'remove': {
      tokenIndex.delete(pl.token);
      doneRequests.delete(pl.id);
      state.players.delete(pl.id);
      for (const m of state.markets.values()) {
        m.positions.delete(pl.id);
        if (m.payouts) m.payouts.delete(pl.id);
      }
      break;
    }
    default:
      throw new HttpError(400, 'Unknown action.');
  }
  changed();
}

function adminSettings(body) {
  const merged = { ...state.settings };
  for (const key of Object.keys(DEFAULT_SETTINGS)) {
    if (Object.prototype.hasOwnProperty.call(body, key)) merged[key] = body[key];
  }
  const wasPaused = state.settings.paused;
  state.settings = normalizeSettings(merged);
  if (state.settings.paused !== wasPaused) log(state.settings.paused ? 'The host paused all predictions.' : 'Predictions are on again.');
  changed();
}

function adminReset(body) {
  if (body.confirm !== 'RESET') throw new HttpError(400, 'Type RESET to confirm.');
  saveNow();
  try {
    if (fs.existsSync(STATE_FILE)) fs.copyFileSync(STATE_FILE, path.join(DATA_DIR, `archive-${Date.now()}.json`));
  } catch (err) {
    throw new HttpError(500, 'Could not archive the old game, so nothing was reset: ' + err.message);
  }
  state = freshState({ adminPin: state.adminPin, settings: state.settings, seq: state.seq });
  doneRequests.clear();
  rebuildTokenIndex();
  changed();
  log('Game reset. The old game was archived in the data folder.');
}

// ---------------------------------------------------------------- http plumbing

function sendJson(res, status, obj, extraHeaders) {
  if (res.headersSent || res.writableEnded) return;
  let body;
  try {
    body = JSON.stringify(obj);
  } catch (_) {
    status = 500;
    body = '{"error":"Server error."}';
  }
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    ...SECURITY_HEADERS,
    ...(extraHeaders || {}),
  });
  res.end(body);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const type = String(req.headers['content-type'] || '').toLowerCase();
    if (!type.startsWith('application/json')) {
      req.resume();
      reject(new HttpError(415, 'Send JSON.'));
      return;
    }
    let size = 0;
    let settled = false;
    const chunks = [];
    const fail = (err) => {
      if (settled) return;
      settled = true;
      chunks.length = 0;
      req.resume(); // drain what is left so the reply can go out
      reject(err);
    };
    req.on('data', (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > LIMITS.bodyBytes) fail(new HttpError(413, 'That request is too large.'));
      else chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      if (size === 0) return resolve({});
      try {
        const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!isObject(value)) return reject(new HttpError(400, 'Bad request.'));
        resolve(value);
      } catch (_) {
        reject(new HttpError(400, 'Bad request.'));
      }
    });
    req.on('error', () => fail(new HttpError(400, 'Bad request.')));
    req.on('aborted', () => fail(new HttpError(400, 'Request was cut off.')));
  });
}

function clientIp(req) {
  return (req.socket && req.socket.remoteAddress) || 'unknown';
}

const devicesSeen = new Map(); // ip of a phone or other device on the Wi-Fi -> last time it asked for anything
function noteDevice(req) {
  const ip = clientIp(req);
  if (ip === 'unknown' || isLoopback(ip)) return;
  if (devicesSeen.size > 500 && !devicesSeen.has(ip)) return;
  devicesSeen.set(ip, Date.now());
}
/** What the host needs to know before the guests arrive. */
function setupCheck() {
  const now = Date.now();
  let lastMinute = 0;
  let lastAt = 0;
  for (const at of devicesSeen.values()) {
    if (now - at <= 60000) lastMinute += 1;
    if (at > lastAt) lastAt = at;
  }
  return {
    joinUrl,
    onWifi: !!process.env.PUBLIC_URL || !!lanAddress(),
    devicesLastMinute: lastMinute,
    lastDeviceAt: lastAt || null,
    screens: sseClients.size,
  };
}

const buckets = new Map(); // ip -> { tokens, at }
function isLoopback(ip) {
  return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
}
function rateLimit(req) {
  const ip = clientIp(req);
  if (isLoopback(ip)) return; // the host's own Mac (TV and admin desk) is not throttled
  const now = Date.now();
  let b = buckets.get(ip);
  if (!b) {
    b = { tokens: 30, at: now };
    buckets.set(ip, b);
  }
  b.tokens = Math.min(30, b.tokens + ((now - b.at) / 1000) * 10);
  b.at = now;
  if (b.tokens < 1) throw new HttpError(429, 'Slow down a little.');
  b.tokens -= 1;
}

const pinFailures = new Map(); // ip -> { count, resetAt }
function requireAdmin(req) {
  const ip = clientIp(req);
  const now = Date.now();
  let f = pinFailures.get(ip);
  if (f && now > f.resetAt) {
    pinFailures.delete(ip);
    f = null;
  }
  if (f && f.count >= 8) throw new HttpError(429, 'Too many wrong PINs. Wait five minutes.');
  const pin = req.headers['x-admin-pin'];
  if (typeof pin === 'string' && pin.length <= 12 && safeEqual(pin, state.adminPin)) return;
  if (!f) {
    f = { count: 0, resetAt: now + 5 * 60 * 1000 };
    pinFailures.set(ip, f);
  }
  f.count += 1;
  throw new HttpError(401, 'Wrong PIN.');
}

function getCookie(req, name) {
  const header = req.headers.cookie;
  if (typeof header !== 'string' || header.length > 4096) return null;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}
function playerFromReq(req) {
  const token = getCookie(req, 'pm');
  if (!token || !TOKEN_RE.test(token)) return null;
  const id = tokenIndex.get(token);
  return id ? state.players.get(id) || null : null;
}
function requirePlayer(req) {
  const pl = playerFromReq(req);
  if (!pl) throw new HttpError(401, 'Join the market first.');
  return pl;
}
function playerCookie(token) {
  return `pm=${token}; Path=/; Max-Age=${7 * 24 * 3600}; HttpOnly; SameSite=Lax`;
}

// ---- live updates (server-sent events)

const sseClients = new Set();
let broadcastTimer = null;

function openSse(req, res) {
  if (sseClients.size >= LIMITS.sseClients) throw new HttpError(503, 'Too many screens are connected.');
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
    ...SECURITY_HEADERS,
  });
  req.socket.setTimeout(0);
  req.socket.setNoDelay(true);
  sseClients.add(res);
  const drop = () => sseClients.delete(res);
  res.on('close', drop);
  res.on('error', drop);
  sseWrite(res, 'retry: 2000\n\n');
  sseWrite(res, 'event: state\ndata: ' + JSON.stringify(publicSnapshot()) + '\n\n');
}
function sseWrite(res, text) {
  try {
    if (res.writableEnded || res.destroyed) {
      sseClients.delete(res);
      return;
    }
    if (res.writableLength > 1024 * 1024) {
      // A screen that stopped reading: drop it, it reconnects by itself.
      sseClients.delete(res);
      res.destroy();
      return;
    }
    res.write(text);
  } catch (_) {
    sseClients.delete(res);
  }
}
function scheduleBroadcast() {
  if (broadcastTimer) return;
  broadcastTimer = setTimeout(() => {
    broadcastTimer = null;
    let payload;
    try {
      payload = 'event: state\ndata: ' + JSON.stringify(publicSnapshot()) + '\n\n';
    } catch (err) {
      log('Could not build the live update:', err.message);
      return;
    }
    for (const res of sseClients) sseWrite(res, payload);
  }, 60);
}

// ---- static files

function serveStatic(req, res, pathname) {
  const entry = STATIC[pathname];
  if (!entry) return false;
  const file = path.join(PUBLIC_DIR, entry[0]);
  fs.readFile(file, (err, buf) => {
    if (err) {
      sendJson(res, 500, { error: 'A page file is missing: ' + entry[0] });
      return;
    }
    res.writeHead(200, {
      'Content-Type': entry[1],
      'Content-Length': buf.length,
      'Cache-Control': 'no-cache',
      ...SECURITY_HEADERS,
    });
    res.end(req.method === 'HEAD' ? undefined : buf);
  });
  return true;
}

// ---- routes

async function handle(req, res) {
  let url;
  try {
    url = new URL(req.url || '/', 'http://local');
  } catch (_) {
    throw new HttpError(400, 'Bad request.');
  }
  const p = url.pathname;
  const method = req.method || 'GET';
  noteDevice(req);

  if (method === 'GET' || method === 'HEAD') {
    if (serveStatic(req, res, p)) return;
    if (p === '/qr.svg') {
      const svg = await qrSvg();
      if (!svg) throw new HttpError(503, 'QR codes are not available. Type the address instead.');
      res.writeHead(200, { 'Content-Type': 'image/svg+xml; charset=utf-8', 'Cache-Control': 'no-store', ...SECURITY_HEADERS });
      res.end(svg);
      return;
    }
    if (p === '/api/state') return sendJson(res, 200, publicSnapshot());
    if (p === '/api/events') return openSse(req, res);
    if (p === '/api/me') {
      const pl = playerFromReq(req);
      return sendJson(res, 200, { player: pl ? mePayload(pl) : null });
    }
    if (p === '/api/admin/state') {
      requireAdmin(req);
      return sendJson(res, 200, adminSnapshot());
    }
    if (p === '/favicon.ico') {
      res.writeHead(204, SECURITY_HEADERS);
      res.end();
      return;
    }
    throw new HttpError(404, 'Not found.');
  }

  if (method !== 'POST') throw new HttpError(405, 'Method not allowed.');
  rateLimit(req);
  const body = await readJson(req);

  switch (p) {
    case '/api/join': {
      const { player, token } = actionJoin(req, body);
      return sendJson(res, 200, { player: mePayload(player) }, { 'Set-Cookie': playerCookie(token) });
    }
    case '/api/rejoin': {
      const { player, token } = actionRejoin(req, body);
      return sendJson(res, 200, { player: mePayload(player) }, { 'Set-Cookie': playerCookie(token) });
    }
    case '/api/ask': {
      const pl = requirePlayer(req);
      actionAsk(pl, body);
      return sendJson(res, 200, { ok: true, player: mePayload(pl) });
    }
    case '/api/buy': {
      const pl = requirePlayer(req);
      const out = onceOnly(pl, body, () => actionBuy(pl, body));
      return sendJson(res, 200, { ok: true, ...out, player: mePayload(pl) });
    }
    case '/api/sell': {
      const pl = requirePlayer(req);
      const out = onceOnly(pl, body, () => actionSell(pl, body));
      return sendJson(res, 200, { ok: true, ...out, player: mePayload(pl) });
    }
    case '/api/admin/market':
      requireAdmin(req);
      adminMarket(body);
      return sendJson(res, 200, adminSnapshot());
    case '/api/admin/player':
      requireAdmin(req);
      adminPlayer(body);
      return sendJson(res, 200, adminSnapshot());
    case '/api/admin/settings':
      requireAdmin(req);
      adminSettings(body);
      return sendJson(res, 200, adminSnapshot());
    case '/api/admin/reset':
      requireAdmin(req);
      adminReset(body);
      return sendJson(res, 200, adminSnapshot());
    default:
      throw new HttpError(404, 'Not found.');
  }
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((err) => {
    const status = err instanceof HttpError ? err.status : 500;
    if (status >= 500) log('Error on', req.method, req.url, '-', err && err.stack ? err.stack : err);
    const message = err instanceof HttpError ? err.message : 'The market hit a problem. Try again.';
    if (res.headersSent) {
      try { res.destroy(); } catch (_) { /* nothing left to do */ }
      return;
    }
    const reply = { error: message };
    if (err instanceof HttpError && err.reason) reply.reason = err.reason;
    sendJson(res, status, reply, status === 413 ? { Connection: 'close' } : undefined);
  });
});
server.on('clientError', (_err, socket) => {
  try { socket.destroy(); } catch (_) { /* already gone */ }
});
server.keepAliveTimeout = 65000;
server.headersTimeout = 70000; // longer than keep-alive, so an idle phone is not cut off mid-request

// ---------------------------------------------------------------- timers

function tick() {
  const now = Date.now();
  let touched = false;
  for (const m of state.markets.values()) {
    if (m.status === 'open' && m.closesAt && now >= m.closesAt) {
      m.status = 'closed';
      touched = true;
      log('Predictions closed:', m.question);
    }
  }
  if (touched) changed();
}

function startTimers() {
  // New page files: tell the open screens, once the files have been still for one round.
  setInterval(() => safely(() => {
    const now = readBuild();
    if (now && now === buildSeen && now !== build) {
      build = now;
      log('The pages changed. Open screens load the new version.');
      scheduleBroadcast();
    }
    buildSeen = now;
  }), 2000);
  setInterval(() => safely(tick), 1000);
  setInterval(() => safely(() => {
    for (const res of sseClients) sseWrite(res, 'event: hb\ndata: ' + Date.now() + '\n\n');
  }), 15000);
  setInterval(() => safely(() => {
    const next = computeJoinUrl();
    if (next !== joinUrl) {
      joinUrl = next;
      log('The address changed. Phones now join at', joinUrl);
      changed();
    }
  }), 10000);
  setInterval(() => safely(backupNow), 120000);
  setInterval(() => safely(() => {
    const now = Date.now();
    for (const [ip, b] of buckets) if (now - b.at > 600000) buckets.delete(ip);
    for (const [ip, f] of pinFailures) if (now > f.resetAt) pinFailures.delete(ip);
    for (const [ip, f] of codeFailures) if (now > f.resetAt) codeFailures.delete(ip);
    for (const [ip, at] of devicesSeen) if (now - at > 3600000) devicesSeen.delete(ip);
  }), 60000);
}
function safely(fn) {
  try {
    fn();
  } catch (err) {
    log('Timer error:', err && err.stack ? err.stack : err);
  }
}

// ---------------------------------------------------------------- start / stop

function shutdown(signal) {
  log('Stopping (' + signal + '). Saving the game.');
  if (saveTimer) clearTimeout(saveTimer);
  saveNow();
  process.exit(0);
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('uncaughtException', (err) => {
  // Keep the party going: log it, save, carry on.
  log('Unexpected error:', err && err.stack ? err.stack : err);
  try { saveNow(); } catch (_) { /* already logged */ }
});
process.on('unhandledRejection', (err) => {
  log('Unexpected rejection:', err && err.stack ? err.stack : err);
});

loadState();
saveNow();
startTimers();

server.on('error', (err) => {
  if (err && err.code === 'EADDRINUSE') {
    console.error(`Port ${PORT} is already in use. Stop the other copy, or start with PORT=3001 npm start`);
  } else {
    console.error('Server could not start:', err);
  }
  process.exit(1);
});
server.listen(PORT, HOST, () => {
  const line = '-'.repeat(56);
  console.log(line);
  console.log(' ' + state.settings.title);
  console.log(line);
  console.log(' TV board    http://localhost:' + PORT + '/tv');
  console.log(' Admin desk  ' + joinUrl + 'admin');
  console.log(' Admin PIN   ' + state.adminPin);
  console.log(' Phones join ' + joinUrl + '  (same Wi-Fi)');
  if (!QRCode) console.log(' QR library missing: run "npm install". The TV shows the address as text for now.');
  console.log(line);
});
