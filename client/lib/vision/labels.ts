// The things the object detector knows out of the box (the 80 everyday
// categories of the COCO dataset it was trained on), their Arabic names, and
// the words people use when searching for them.

export const COCO = [
  'person', 'bicycle', 'car', 'motorcycle', 'airplane', 'bus', 'train', 'truck', 'boat', 'traffic light',
  'fire hydrant', 'stop sign', 'parking meter', 'bench', 'bird', 'cat', 'dog', 'horse', 'sheep', 'cow',
  'elephant', 'bear', 'zebra', 'giraffe', 'backpack', 'umbrella', 'handbag', 'tie', 'suitcase', 'frisbee',
  'skis', 'snowboard', 'sports ball', 'kite', 'baseball bat', 'baseball glove', 'skateboard', 'surfboard', 'tennis racket', 'bottle',
  'wine glass', 'cup', 'fork', 'knife', 'spoon', 'bowl', 'banana', 'apple', 'sandwich', 'orange',
  'broccoli', 'carrot', 'hot dog', 'pizza', 'donut', 'cake', 'chair', 'couch', 'potted plant', 'bed',
  'dining table', 'toilet', 'tv', 'laptop', 'mouse', 'remote', 'keyboard', 'cell phone', 'microwave', 'oven',
  'toaster', 'sink', 'refrigerator', 'book', 'clock', 'vase', 'scissors', 'teddy bear', 'hair drier', 'toothbrush',
] as const;
export type CocoLabel = (typeof COCO)[number];

export function isCoco(v: string): v is CocoLabel {
  return (COCO as readonly string[]).includes(v);
}

const AR: Record<CocoLabel, string> = {
  person: 'شخص', bicycle: 'دراجة', car: 'سيارة', motorcycle: 'دراجة نارية', airplane: 'طائرة', bus: 'حافلة', train: 'قطار', truck: 'شاحنة', boat: 'قارب', 'traffic light': 'إشارة مرور',
  'fire hydrant': 'صنبور إطفاء', 'stop sign': 'إشارة توقف', 'parking meter': 'عداد موقف', bench: 'مقعد', bird: 'طائر', cat: 'قطة', dog: 'كلب', horse: 'حصان', sheep: 'خروف', cow: 'بقرة',
  elephant: 'فيل', bear: 'دب', zebra: 'حمار وحشي', giraffe: 'زرافة', backpack: 'حقيبة ظهر', umbrella: 'مظلة', handbag: 'حقيبة يد', tie: 'ربطة عنق', suitcase: 'حقيبة سفر', frisbee: 'قرص طائر',
  skis: 'زلاجات', snowboard: 'لوح تزلج على الثلج', 'sports ball': 'كرة', kite: 'طائرة ورقية', 'baseball bat': 'مضرب بيسبول', 'baseball glove': 'قفاز بيسبول', skateboard: 'لوح تزلج', surfboard: 'لوح ركوب الأمواج', 'tennis racket': 'مضرب تنس', bottle: 'زجاجة',
  'wine glass': 'كأس', cup: 'كوب', fork: 'شوكة', knife: 'سكين', spoon: 'ملعقة', bowl: 'وعاء', banana: 'موزة', apple: 'تفاحة', sandwich: 'شطيرة', orange: 'برتقالة',
  broccoli: 'بروكلي', carrot: 'جزرة', 'hot dog': 'هوت دوغ', pizza: 'بيتزا', donut: 'دونات', cake: 'كعكة', chair: 'كرسي', couch: 'أريكة', 'potted plant': 'نبتة', bed: 'سرير',
  'dining table': 'طاولة', toilet: 'مرحاض', tv: 'تلفاز', laptop: 'حاسوب محمول', mouse: 'فأرة', remote: 'جهاز تحكم', keyboard: 'لوحة مفاتيح', 'cell phone': 'هاتف', microwave: 'ميكروويف', oven: 'فرن',
  toaster: 'محمصة', sink: 'مغسلة', refrigerator: 'ثلاجة', book: 'كتاب', clock: 'ساعة', vase: 'مزهرية', scissors: 'مقص', 'teddy bear': 'دمية دب', 'hair drier': 'مجفف شعر', toothbrush: 'فرشاة أسنان',
};

const EN_NAME: Partial<Record<CocoLabel, string>> = { tv: 'TV', 'cell phone': 'phone', 'hair drier': 'hair dryer', 'potted plant': 'plant', 'dining table': 'table', 'sports ball': 'ball' };

/** A label as shown to people, in the interface language. Custom labels are shown as they were typed. */
export function labelName(label: string, lang: 'en' | 'ar'): string {
  if (label === 'number plate') return lang === 'ar' ? 'لوحة أرقام' : 'number plate';
  if (!isCoco(label)) return label;
  return lang === 'ar' ? AR[label] : (EN_NAME[label] ?? label);
}

// Words that stand for several categories at once.
const GROUPS: Record<string, CocoLabel[]> = {
  vehicle: ['car', 'truck', 'bus', 'motorcycle', 'bicycle', 'train', 'boat', 'airplane'],
  vehicles: ['car', 'truck', 'bus', 'motorcycle', 'bicycle', 'train', 'boat', 'airplane'],
  traffic: ['car', 'truck', 'bus', 'motorcycle', 'bicycle'],
  animal: ['bird', 'cat', 'dog', 'horse', 'sheep', 'cow', 'elephant', 'bear', 'zebra', 'giraffe'],
  animals: ['bird', 'cat', 'dog', 'horse', 'sheep', 'cow', 'elephant', 'bear', 'zebra', 'giraffe'],
  pet: ['cat', 'dog', 'bird'],
  pets: ['cat', 'dog', 'bird'],
  bag: ['backpack', 'handbag', 'suitcase'],
  bags: ['backpack', 'handbag', 'suitcase'],
  luggage: ['suitcase', 'backpack', 'handbag'],
  people: ['person'],
  someone: ['person'],
  anyone: ['person'],
  human: ['person'],
  man: ['person'],
  woman: ['person'],
  child: ['person'],
  kid: ['person'],
  visitor: ['person'],
  bike: ['bicycle', 'motorcycle'],
  bikes: ['bicycle', 'motorcycle'],
  motorbike: ['motorcycle'],
  scooter: ['motorcycle'],
  van: ['truck', 'car'],
  lorry: ['truck'],
  pickup: ['truck'],
  taxi: ['car'],
  cars: ['car'],
  trucks: ['truck'],
  dogs: ['dog'],
  cats: ['cat'],
  birds: ['bird'],
  phone: ['cell phone'],
  mobile: ['cell phone'],
  television: ['tv'],
  sofa: ['couch'],
  plant: ['potted plant'],
  table: ['dining table'],
  ball: ['sports ball'],
  fridge: ['refrigerator'],
  plane: ['airplane'],
  aeroplane: ['airplane'],
  ship: ['boat'],
  // Arabic, written in the normalised form search uses (see normalise below)
  'سياره': ['car'], 'سيارات': ['car'], 'مركبه': ['car', 'truck', 'bus', 'motorcycle'], 'مركبات': ['car', 'truck', 'bus', 'motorcycle'],
  'شاحنه': ['truck'], 'شاحنات': ['truck'], 'باص': ['bus'], 'حافله': ['bus'], 'دراجه': ['bicycle', 'motorcycle'], 'دراجه ناريه': ['motorcycle'], 'موتور': ['motorcycle'],
  'شخص': ['person'], 'اشخاص': ['person'], 'ناس': ['person'], 'احد': ['person'], 'زاير': ['person'], 'رجل': ['person'], 'امراه': ['person'], 'طفل': ['person'],
  'حيوان': ['bird', 'cat', 'dog', 'horse', 'sheep', 'cow'], 'حيوانات': ['bird', 'cat', 'dog', 'horse', 'sheep', 'cow'],
  'كلب': ['dog'], 'كلاب': ['dog'], 'قطه': ['cat'], 'قطط': ['cat'], 'بسه': ['cat'], 'طاير': ['bird'], 'طيور': ['bird'], 'حصان': ['horse'], 'خيل': ['horse'],
  'خروف': ['sheep'], 'غنم': ['sheep'], 'بقره': ['cow'], 'جمل': ['horse', 'cow'],
  'حقيبه': ['backpack', 'handbag', 'suitcase'], 'شنطه': ['backpack', 'handbag', 'suitcase'], 'مظله': ['umbrella'], 'قارب': ['boat'], 'طياره': ['airplane'],
};

/** Lower case, no Arabic diacritics, one form of alef, ta marbuta as ha, ya for alef maqsura. */
export function normalise(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFKC')
    .replace(/[ً-ْـ]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/[^\p{L}\p{N} ]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const AR_INDEX = new Map<string, CocoLabel>(Object.entries(AR).map(([k, v]) => [normalise(v), k as CocoLabel]));

/** The built-in categories a search word could mean. */
export function cocoFor(word: string): CocoLabel[] {
  const w = normalise(word);
  if (!w) return [];
  if (isCoco(w)) return [w];
  const named = (Object.entries(EN_NAME) as [CocoLabel, string][]).find(([, v]) => v.toLowerCase() === w);
  if (named) return [named[0]];
  if (GROUPS[w]) return GROUPS[w];
  const ar = AR_INDEX.get(w);
  if (ar) return [ar];
  // A plural or a word with "the": cars, the car, السيارة
  const stem = w.replace(/^(the|al|ال)\s?/, '').replace(/(es|s)$/, '');
  if (stem !== w) return cocoFor(stem);
  return [];
}
