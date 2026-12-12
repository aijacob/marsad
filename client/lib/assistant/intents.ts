import type { LayerKey } from '../../components/Layers';
import type { MapStyleId } from '../settings';

// The assistant's understanding of what you said. A small, predictable
// parser that runs entirely in the browser: no language model, no server,
// nothing you say leaves the page because of it. If it is not sure what you
// meant, it says so instead of guessing.

export type Intent =
  | { kind: 'goto'; place: string }
  | { kind: 'world' }
  | { kind: 'zoom'; dir: 1 | -1 }
  | { kind: 'layer'; layer: LayerKey; on: boolean }
  | { kind: 'style'; style: MapStyleId }
  | { kind: 'projection'; globe: boolean }
  | { kind: 'labels'; on: boolean }
  | { kind: 'briefing' }
  | { kind: 'biggest'; layer: 'earthquakes' | 'any' }
  | { kind: 'near'; place: string | 'me'; layer: 'earthquakes' | 'any' }
  | { kind: 'track'; satellite: string }
  | { kind: 'where'; satellite: string }
  | { kind: 'stopFollow' }
  | { kind: 'replay'; range: '24h' | '7d' }
  | { kind: 'live' }
  | { kind: 'spaceWeather' }
  | { kind: 'sources' }
  | { kind: 'settings' }
  | { kind: 'lock' }
  | { kind: 'quiet' }
  | { kind: 'help' }
  | { kind: 'thanks' }
  | { kind: 'language'; lang: 'en' | 'ar' }
  | { kind: 'news'; about?: string; place?: string }
  | { kind: 'sightings'; query: string }
  /** the camera wall, optionally searching cameras in a place */
  | { kind: 'wall'; query?: string }
  | { kind: 'unknown'; text: string };

const LAYER_WORDS: [RegExp, LayerKey][] = [
  [/\b(live satellites?( view| imagery| pictures?| images?)?|weather satellites?|live clouds?|clouds? (right )?now)\b/, 'live'],
  [/\b(tsunamis?|tidal waves?)\b/, 'tsunami'],
  [/\b(earth ?quakes?|quakes?|seismic)\b/, 'earthquakes'],
  [/\b(fires?|wildfires?|storms?|volcano(es)?|natural events?|hurricanes?|cyclones?|typhoons?)\b/, 'events'],
  [/\b(disaster alerts?|alerts?|gdacs)\b/, 'alerts'],
  [/\b(weather warnings?|severe weather|warnings?)\b/, 'weather'],
  [/\b(aircraft|planes?|flights?|airplanes?)\b/, 'aircraft'],
  [/\b(ships?|vessels?|boats?|shipping|maritime|ais)\b/, 'ships'],
  [/\b(my cameras?|my cams?|home cameras?)\b/, 'mycams'],
  [/\b(traffic cameras?|cameras?|cams?|cctv)\b/, 'cameras'],
  [/\b(satellites?|orbits?|space stations?)\b/, 'satellites'],
  [/\b(auroras?|northern lights|southern lights)\b/, 'aurora'],
  [/\b(rain|radar|precipitation)\b/, 'radar'],
  [/\b(world news|news|headlines)\b/, 'news'],
  [/\b(satellite imagery|imagery|satellite view|photos? from space)\b/, 'imagery'],
];

const STYLES: [RegExp, MapStyleId][] = [
  [/\bops\b|\bcity lights\b/, 'ops'],
  [/\bholo(graphic|gram)?\b|\bblue marble\b|\bglass\b/, 'holo'],
  [/\bember\b|\bmolten\b|\borange\b/, 'ember'],
  [/\bchart\b|\blight (map|mode)\b|\bday(time)? map\b/, 'chart'],
  [/\bnight\b|\bdark (map|mode)\b/, 'night'],
];

/** Arabic letters vary in ways speech and keyboards do not agree on. */
export function normArabic(s: string): string {
  return s
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي');
}

const ARABIC = /[\u0600-\u06FF]/;

function clean(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFKC')
    .replace(/[’']/g, '')
    .replace(/[^\p{L}\p{N}\s.-]/gu, ' ')
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Strip a leading wake word and politeness so commands read the same. */
export function stripPreamble(text: string, wake: string): string {
  let t = clean(text);
  const w = clean(wake);
  if (w && t.startsWith(w)) t = t.slice(w.length).trim();
  return t.replace(/^(hey|ok|okay|please|can you|could you|would you|i want to|i want you to|lets|let us)\b\s*/g, '').replace(/\bplease\b/g, '').trim();
}

const PLACE_TAIL = /\s+(please|now|for me|on the map)$/;

const CAMS = String.raw`(?:my|our|the|home)\s+(?:own\s+)?cameras?`;

/** "find cars on my cameras", "when did my cameras last see the dog", "what did my cameras see". */
function sightingsQuery(t: string): string | null {
  if (new RegExp(`^(?:what|anything)\\s+(?:did|have|has)\\s+${CAMS}\\s+(?:see|seen|spot|spotted|notice|noticed)\\b`).test(t)) return '';
  let m = t.match(new RegExp(`^(?:find|search(?: for)?|look for|show(?: me)?|any|were there(?: any)?|was there(?: an?)?|did\\s+${CAMS}\\s+see)\\s+(.+?)\\s+(?:on|in|from|at|by)\\s+${CAMS}$`));
  if (m) return m[1].replace(/^(any|the|a|an)\s+/, '');
  m = t.match(new RegExp(`^(?:when|where)\\s+(?:did|was|were)\\s+(?:${CAMS}\\s+(?:last\\s+)?see|(?:the\\s+)?last\\s+seen?)\\s+(.+)$`));
  if (m) return m[1].replace(/^(any|the|a|an)\s+/, '');
  m = t.match(/^(?:show(?: me)?\s+)?sightings?(?:\s+(?:of|with))?\s*(.*)$/);
  if (m) return m[1].replace(/^(any|the|a|an)\s+/, '');
  return null;
}

/** "open the camera wall" → '', "cameras in London" → 'london', anything else → null. */
function wallQuery(t: string): string | null {
  if (/^(?:open |show |go to )?(?:me )?(?:the |my )?camera wall$|^(?:open |show )(?:me )?(?:my )?pinned cameras$/.test(t)) return '';
  const m = t.match(/^(?:(?:show|find|search(?: for)?|open|any|are there(?: any)?)\s+)?(?:me\s+)?(?:the\s+)?(?:public\s+|traffic\s+|road\s+|live\s+)?(?:cameras?|cams?|webcams?|cctv)\s+(?:in|at|near|on|around|for)\s+(.+)$/);
  if (m) return m[1].replace(PLACE_TAIL, '').replace(/^the\s+/, '').trim() || null;
  return null;
}

export function parse(input: string, wake = ''): Intent {
  if (ARABIC.test(input)) return parseArabic(input, wake);
  const t = stripPreamble(input, wake);
  if (!t) return { kind: 'unknown', text: input };

  if (/\b(speak|switch to|use|in|change to|interface in) arabic\b|^arabic$/.test(t)) return { kind: 'language', lang: 'ar' };
  if (/\b(speak|switch to|use|in|change to|interface in) english\b|^english$/.test(t)) return { kind: 'language', lang: 'en' };

  const seen = sightingsQuery(t);
  if (seen !== null) return { kind: 'sightings', query: seen };
  const wall = wallQuery(t);
  if (wall !== null) return wall ? { kind: 'wall', query: wall } : { kind: 'wall' };

  if (/^(help|what can (you|i) (do|say)|commands?)\b/.test(t)) return { kind: 'help' };
  if (/^(thanks|thank you|cheers|good job|nice)\b/.test(t)) return { kind: 'thanks' };
  if (/\b(stop following|stop tracking|unfollow|let go)\b/.test(t)) return { kind: 'stopFollow' };
  if (/^(stop|quiet|shut up|be quiet|silence|cancel|never ?mind)\b/.test(t)) return { kind: 'quiet' };
  if (/\b(lock( it| marsad| up)?|secure (it|the app))\b/.test(t) && !/\bunlock\b/.test(t)) return { kind: 'lock' };
  if (/\b(open )?settings\b|\bpreferences\b/.test(t)) return { kind: 'settings' };

  let n = t.match(/^(?:(?:show|give|tell|read) (?:me )?)?(?:the )?(?:latest |world |top )?(?:news|headlines|stories)\s+(?:about|on|regarding|for)\s+(.+)$/);
  if (n) return { kind: 'news', about: n[1].replace(PLACE_TAIL, '') };
  n = t.match(/^(?:(?:show|give|tell|read) (?:me )?)?(?:the )?(?:latest |world |top )?(?:news|headlines|stories)\s+(?:from|in|near|around)\s+(.+)$/);
  if (n) {
    const place = n[1].replace(PLACE_TAIL, '');
    return { kind: 'news', place: /^(me|here|my location|where i am)$/.test(place) ? 'me' : place };
  }
  if (/^(?:(?:show|give|tell|read) (?:me )?)?(?:the )?(?:latest |world |top )?(news|headlines|top stories)( now| today)?$|^whats in the news\b|^what is in the news\b/.test(t)) {
    return { kind: 'news' };
  }

  if (/\b(brief(ing)?|status report|sitrep|situation report|whats (happening|going on)|what did i miss|catch me up|update me|morning report|summary)\b/.test(t)) {
    return { kind: 'briefing' };
  }
  if (/\b(space weather|geomagnetic|kp index|solar storm)\b/.test(t)) return { kind: 'spaceWeather' };
  if (/\b(sources?|data health|feeds?) (status|health|working|ok)\b|\bare (the )?(feeds|sources) (ok|working|live)\b/.test(t)) {
    return { kind: 'sources' };
  }

  let m = t.match(/\b(?:track|follow|lock on(?: to)?|chase)\s+(?:the\s+)?(.+)$/);
  if (m) return { kind: 'track', satellite: m[1].replace(PLACE_TAIL, '') };
  m = t.match(/\bwhere(?: is|s)\s+(?:the\s+)?(.+?)(?:\s+(?:now|right now|at the moment))?$/);
  if (m && /\b(iss|station|tiangong|hubble|telescope|landsat|terra|aqua|noaa|goes|sentinel|himawari|starlink|navstar|gps|galileo|suomi)\b/.test(m[1])) {
    return { kind: 'where', satellite: m[1] };
  }

  if (/\b(replay|play ?back|rewind)\b/.test(t)) return { kind: 'replay', range: /\bweek\b/.test(t) ? '7d' : '24h' };
  if (/\b(back to live|go live|live view|show live)\b/.test(t) && !/\b(satellites?|clouds?|cameras?|video)\b/.test(t)) return { kind: 'live' };

  if (/\b(biggest|largest|strongest|worst|most serious)\b/.test(t)) {
    return { kind: 'biggest', layer: /\bquake|earthquake\b/.test(t) ? 'earthquakes' : 'any' };
  }
  m = t.match(/\b(?:anything|events?|earthquakes?|quakes?|what is happening|whats happening)\s+(?:near|around|close to|in)\s+(.+)$/);
  if (m) {
    const place = m[1].replace(PLACE_TAIL, '');
    return { kind: 'near', place: /^(me|here|my location|where i am)$/.test(place) ? 'me' : place, layer: /quake/.test(t) ? 'earthquakes' : 'any' };
  }

  if (/\b(just the map|no labels|hide (all )?(the )?(labels|names)|clean map)\b/.test(t)) return { kind: 'labels', on: false };
  if (/\b(show (the )?(labels|names)|labels on|bring back (the )?(labels|names))\b/.test(t)) return { kind: 'labels', on: true };
  if (/\b(flat( map)?|2d|mercator)\b/.test(t) && /\b(switch|go|make|show|use|flat)\b/.test(t)) return { kind: 'projection', globe: false };
  if (/\b(globe|3d|sphere)\b/.test(t) && /\b(switch|go|make|show|use|back)\b/.test(t)) return { kind: 'projection', globe: true };
  if (/\b(style|mode|theme|look|switch to|use)\b/.test(t)) {
    for (const [re, style] of STYLES) if (re.test(t)) return { kind: 'style', style };
  }

  if (/^(zoom in|closer|enhance|get closer)\b/.test(t)) return { kind: 'zoom', dir: 1 };
  if (/^(zoom out|further|pull back|wider)\b/.test(t)) return { kind: 'zoom', dir: -1 };
  if (/\b(whole world|entire world|whole globe|home|reset (the )?view|overview)\b/.test(t)) return { kind: 'world' };

  const show = /\b(show|turn on|enable|display|add|bring up|switch on)\b/.test(t);
  const hide = /\b(hide|turn off|disable|remove|switch off|clear)\b/.test(t);
  if (show || hide) {
    for (const [re, layer] of LAYER_WORDS) if (re.test(t)) return { kind: 'layer', layer, on: !hide };
  }

  m = t.match(/^(?:go to|fly to|take me to|show me|zoom (?:in )?(?:to|on)|focus on|navigate to|open|find|look at|center on|centre on)\s+(.+)$/);
  if (m) {
    const place = m[1].replace(PLACE_TAIL, '');
    if (/^(the )?(world|globe|earth)$/.test(place)) return { kind: 'world' };
    return { kind: 'goto', place };
  }

  return { kind: 'unknown', text: input };
}

// --- Arabic -----------------------------------------------------------------------
// The same commands, said the way people in the Gulf would say them. Text is
// normalised first (no diacritics, one form of alef, ta marbuta as ha), so the
// patterns below are written in that normalised form.

const AR_LAYERS: [RegExp, LayerKey][] = [
  [/(زلازل|زلزال|الهزات)/, 'earthquakes'],
  [/(تسونامي)/, 'tsunami'],
  [/(حرايق|حريق|عواصف|عاصفه|براكين|بركان|اعاصير|اعصار)/, 'events'],
  [/(تنبيهات|الكوارث|كوارث|انذارات)/, 'alerts'],
  [/(تحذيرات الطقس|الطقس الشديد)/, 'weather'],
  [/(طايرات|الطيران|رحلات)/, 'aircraft'],
  [/(سفن|السفن|البواخر|الملاحه|المراكب)/, 'ships'],
  [/((اقمار|قمر)[^\n]{0,20}مباشر|السحب|الغيوم)/, 'live'],
  [/(كاميراتي)/, 'mycams'],
  [/(كاميرات|الكاميرات)/, 'cameras'],
  [/(صور الاقمار|صور فضاييه|الصور الفضاييه)/, 'imagery'],
  [/(اقمار|الاقمار|المدارات)/, 'satellites'],
  [/(الشفق)/, 'aurora'],
  [/(الامطار|المطر|رادار)/, 'radar'],
  [/(الاخبار|اخبار)/, 'news'],
];

const AR_STYLES: [RegExp, MapStyleId][] = [
  [/(اضواء المدن|عمليات|اوبس)/, 'ops'],
  [/(هولو|زجاجي|الرخام الازرق)/, 'holo'],
  [/(جمر|الجمر|برتقالي|منصهر)/, 'ember'],
  [/(نهاري|فاتح|خريطه فاتحه)/, 'chart'],
  [/(ليلي|داكن|الليل)/, 'night'],
];

const AR_SATS = /(محطه الفضاء|المحطه|الفضاء الدوليه|هابل|التلسكوب|تيانغونغ|المحطه الصينيه|قمر|ستارلينك|لاندسات|سنتينل)/;

function parseArabic(input: string, wake: string): Intent {
  let t = normArabic(clean(input));
  const w = normArabic(clean(wake));
  for (const name of [w, 'مرصد', 'المرصد', 'يا مرصد']) if (name && t.startsWith(name)) t = t.slice(name.length).trim();
  t = t.replace(/^(يا|لو سمحت|من فضلك|رجاء|ممكن|اريد|ابغي|ابي|بدي)\s+/g, '').replace(/\s*(لو سمحت|من فضلك|رجاء)$/g, '').trim();
  if (!t) return { kind: 'unknown', text: input };

  if (/(بالانجليزي|الانجليزيه|انجليزي|english)/.test(t)) return { kind: 'language', lang: 'en' };
  if (/^(ماذا|ماذا|شو|ايش|وش)\s+(رات|شافت|سجلت)\s+(كاميراتي|الكاميرات)/.test(t)) return { kind: 'sightings', query: '' };
  const sw = t.match(/^(?:ابحث عن|دور علي|دور عن|اعرض|هل رات كاميراتي|متي رات كاميراتي|متي شافت كاميراتي)\s+(.+?)\s+(?:في|من|على|علي)\s+(?:كاميراتي|الكاميرات)$/) ?? t.match(/^(?:هل رات|متي رات|متي شافت)\s+(?:كاميراتي|الكاميرات)\s+(.+)$/);
  if (sw) return { kind: 'sightings', query: sw[1] };
  if (/^(?:افتح |اعرض |اظهر )?(?:لي )?جدار الكاميرات$/.test(t)) return { kind: 'wall' };
  const cw = t.match(/^(?:(?:اعرض|اظهر|ابحث عن|افتح)\s+)?(?:لي\s+)?(?:ال)?كاميرات\s+(?:في|قرب|عند)\s+(.+)$/);
  if (cw) return { kind: 'wall', query: cw[1] };
  let nw = t.match(/(?:اخبار|الاخبار|عناوين)\s+(?:عن|حول|بخصوص)\s+(.+)$/);
  if (nw) return { kind: 'news', about: nw[1] };
  nw = t.match(/(?:اخبار|الاخبار|عناوين)\s+(?:من|في|قرب)\s+(.+)$/);
  if (nw) return { kind: 'news', place: /^(عندي|هنا|موقعي|قربي|حولي)$/.test(nw[1]) ? 'me' : nw[1] };
  if (/^(?:اعرض |اقرا |اعطني )?(الاخبار|اخبار|العناوين|اخر الاخبار|ما الاخبار العالميه|الاخبار العالميه)$/.test(t)) return { kind: 'news' };
  if (/^(مساعده|ساعدني|ماذا تستطيع|ماذا يمكنك|ما الاوامر|الاوامر)/.test(t)) return { kind: 'help' };
  if (/^(شكرا|مشكور|يعطيك العافيه|احسنت|تسلم)/.test(t)) return { kind: 'thanks' };
  if (/(توقف عن (التتبع|المتابعه)|اوقف (التتبع|المتابعه)|الغ التتبع|اترك)/.test(t)) return { kind: 'stopFollow' };
  if (/^(توقف|وقف|اسكت|اصمت|صمت|الغاء|الغ|خلاص|لا تهتم)/.test(t)) return { kind: 'quiet' };
  if (/(اقفل|قفل)/.test(t) && !/افتح/.test(t)) return { kind: 'lock' };
  if (/(الاعدادات|اعدادات|التفضيلات)/.test(t)) return { kind: 'settings' };

  if (/(ملخص|موجز|تقرير|ماذا يحدث|ما الذي يحدث|شو صاير|ايش صاير|ما الاخبار|المستجدات|ماذا فاتني|اطلعني)/.test(t)) {
    return { kind: 'briefing' };
  }
  if (/(طقس الفضاء|الطقس الفضايي|العاصفه الشمسيه|المغناطيسي|موشر kp)/.test(t)) return { kind: 'spaceWeather' };
  if (/(حاله المصادر|المصادر تعمل|هل المصادر|حاله البيانات)/.test(t)) return { kind: 'sources' };

  let m = t.match(/^(?:تتبع|تابع|اتبع|ركز علي)\s+(.+)$/);
  if (m) return { kind: 'track', satellite: m[1] };
  m = t.match(/^(?:اين|وين)\s+(.+?)(?:\s+(?:الان|حاليا))?$/);
  if (m && AR_SATS.test(m[1])) return { kind: 'where', satellite: m[1] };

  if (/(اعد التشغيل|اعد تشغيل|اعاده عرض|اعاده تشغيل|استرجع|ارجع بالزمن)/.test(t)) return { kind: 'replay', range: /اسبوع/.test(t) ? '7d' : '24h' };
  if (/(العوده للمباشر|ارجع للمباشر|البث المباشر|مباشر)/.test(t) && !/(اقمار|قمر|السحب|الغيوم|كاميرا)/.test(t)) return { kind: 'live' };

  if (/(اكبر|اقوي|اشد|الاخطر|اخطر)/.test(t)) return { kind: 'biggest', layer: /(زلزال|زلازل|هزه)/.test(t) ? 'earthquakes' : 'any' };
  m = t.match(/(?:بالقرب من|قريب من|قرب|حول|في محيط)\s+(.+)$/);
  if (m || /(قربي|حولي|بالقرب مني|قريب مني|عندي)/.test(t)) {
    const place = m ? m[1] : 'me';
    const me = !m || /^(مني|هنا|موقعي|انا)$/.test(place);
    return { kind: 'near', place: me ? 'me' : place, layer: /(زلزال|زلازل)/.test(t) ? 'earthquakes' : 'any' };
  }

  if (/(الخريطه فقط|بدون اسماء|بدون تسميات|اخف الاسماء|اخف التسميات|خريطه نظيفه)/.test(t)) return { kind: 'labels', on: false };
  if (/(اظهر الاسماء|اظهر التسميات|رجع الاسماء|ارجع الاسماء)/.test(t)) return { kind: 'labels', on: true };
  if (/(مسطحه|مسطح)/.test(t)) return { kind: 'projection', globe: false };
  if (/(الكره الارضيه|كره|مجسم|ثلاثي الابعاد)/.test(t) && /(اعرض|حول|بدل|استخدم|ارجع|اظهر)/.test(t)) return { kind: 'projection', globe: true };
  if (/(نمط|وضع|ستايل|شكل|مظهر)/.test(t)) {
    for (const [re, style] of AR_STYLES) if (re.test(t)) return { kind: 'style', style };
  }

  if (/^(كبر|تكبير|اقترب|قرب الصوره)/.test(t)) return { kind: 'zoom', dir: 1 };
  if (/^(صغر|تصغير|ابتعد|بعد الصوره)/.test(t)) return { kind: 'zoom', dir: -1 };
  if (/(العالم كله|كل العالم|العالم باكمله|الكره كامله|عرض شامل|العالم كامل)/.test(t)) return { kind: 'world' };

  const show = /(اظهر|اعرض|شغل|فعل|اضف|ورني|وريني)/.test(t);
  const hide = /(اخف|اخفي|طفي|اطفي|اوقف|عطل|ازل|احذف|شيل)/.test(t);
  if (show || hide) {
    for (const [re, layer] of AR_LAYERS) if (re.test(t)) return { kind: 'layer', layer, on: !hide };
  }

  m = t.match(/^(?:اذهب الي|اذهب ل|روح|انتقل الي|خذني الي|طر الي|ودني|اعرض|ورني|وريني|اريني|افتح|ركز علي)\s+(.+)$/);
  if (m) {
    if (/^(العالم|الكره الارضيه|الارض)$/.test(m[1])) return { kind: 'world' };
    return { kind: 'goto', place: m[1] };
  }
  return { kind: 'unknown', text: input };
}

export const EXAMPLES_AR = [
  'أعطني ملخصًا',
  'اذهب إلى دبي',
  'أظهر السفن',
  'تتبع محطة الفضاء',
  'أكبر زلزال اليوم',
  'هل هناك شيء قربي؟',
  'نمط الجمر',
  'الخريطة فقط',
  'أعد تشغيل آخر يوم',
  'طقس الفضاء',
];

export const EXAMPLES = [
  'Give me a briefing',
  'Fly to Dubai',
  'Show ships',
  'Track the space station',
  'Biggest earthquake today',
  'Anything near me?',
  'Switch to ember style',
  'Just the map',
  'Replay the last day',
  'Space weather',
];
