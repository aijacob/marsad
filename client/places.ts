// Places the "Go to" menu knows without asking anyone. Marsad does no
// geocoding, so typing never leaves the browser.

export interface Place {
  name: string;
  /** Arabic name, for the Arabic interface and Arabic voice commands */
  ar?: string;
  hint: string;
  lon: number;
  lat: number;
  zoom: number;
}

export const PLACES: Place[] = [
  { name: 'Dubai', ar: 'دبي', hint: 'United Arab Emirates', lon: 55.27, lat: 25.2, zoom: 9 },
  { name: 'Abu Dhabi', ar: 'أبوظبي', hint: 'United Arab Emirates', lon: 54.37, lat: 24.45, zoom: 9 },
  { name: 'Sharjah', ar: 'الشارقة', hint: 'United Arab Emirates', lon: 55.41, lat: 25.35, zoom: 10 },
  { name: 'Doha', ar: 'الدوحة', hint: 'Qatar', lon: 51.53, lat: 25.29, zoom: 9 },
  { name: 'Riyadh', ar: 'الرياض', hint: 'Saudi Arabia', lon: 46.72, lat: 24.71, zoom: 9 },
  { name: 'Muscat', ar: 'مسقط', hint: 'Oman', lon: 58.41, lat: 23.59, zoom: 9 },
  { name: 'Tehran', ar: 'طهران', hint: 'Iran', lon: 51.39, lat: 35.69, zoom: 8 },
  { name: 'Istanbul', ar: 'إسطنبول', hint: 'Türkiye', lon: 28.98, lat: 41.01, zoom: 8 },
  { name: 'Cairo', ar: 'القاهرة', hint: 'Egypt', lon: 31.24, lat: 30.04, zoom: 8 },
  { name: 'Nairobi', ar: 'نيروبي', hint: 'Kenya', lon: 36.82, lat: -1.29, zoom: 8 },
  { name: 'Lagos', ar: 'لاغوس', hint: 'Nigeria', lon: 3.38, lat: 6.52, zoom: 8 },
  { name: 'Cape Town', ar: 'كيب تاون', hint: 'South Africa', lon: 18.42, lat: -33.92, zoom: 8 },
  { name: 'Mumbai', ar: 'مومباي', hint: 'India', lon: 72.88, lat: 19.08, zoom: 8 },
  { name: 'Delhi', ar: 'دلهي', hint: 'India', lon: 77.21, lat: 28.61, zoom: 8 },
  { name: 'Bengaluru', ar: 'بنغالورو', hint: 'India', lon: 77.59, lat: 12.97, zoom: 9 },
  { name: 'Kochi', ar: 'كوتشي', hint: 'Kerala, India', lon: 76.27, lat: 9.93, zoom: 9 },
  { name: 'Kathmandu', ar: 'كاتماندو', hint: 'Nepal', lon: 85.32, lat: 27.72, zoom: 8 },
  { name: 'Dhaka', ar: 'دكا', hint: 'Bangladesh', lon: 90.41, lat: 23.81, zoom: 8 },
  { name: 'Singapore', ar: 'سنغافورة', hint: 'Singapore', lon: 103.82, lat: 1.35, zoom: 10 },
  { name: 'Jakarta', ar: 'جاكرتا', hint: 'Indonesia', lon: 106.85, lat: -6.21, zoom: 8 },
  { name: 'Manila', ar: 'مانيلا', hint: 'Philippines', lon: 120.98, lat: 14.6, zoom: 8 },
  { name: 'Taipei', ar: 'تايبيه', hint: 'Taiwan', lon: 121.56, lat: 25.03, zoom: 9 },
  { name: 'Tokyo', ar: 'طوكيو', hint: 'Japan', lon: 139.69, lat: 35.69, zoom: 8 },
  { name: 'Seoul', ar: 'سيول', hint: 'South Korea', lon: 126.98, lat: 37.57, zoom: 9 },
  { name: 'Sydney', ar: 'سيدني', hint: 'Australia', lon: 151.21, lat: -33.87, zoom: 8 },
  { name: 'Auckland', ar: 'أوكلاند', hint: 'New Zealand', lon: 174.76, lat: -36.85, zoom: 8 },
  { name: 'London', ar: 'لندن', hint: 'United Kingdom, has traffic cameras', lon: -0.12, lat: 51.51, zoom: 11 },
  { name: 'Paris', ar: 'باريس', hint: 'France', lon: 2.35, lat: 48.86, zoom: 9 },
  { name: 'Rome', ar: 'روما', hint: 'Italy', lon: 12.5, lat: 41.9, zoom: 8 },
  { name: 'Athens', ar: 'أثينا', hint: 'Greece', lon: 23.73, lat: 37.98, zoom: 8 },
  { name: 'Reykjavík', ar: 'ريكيافيك', hint: 'Iceland', lon: -21.94, lat: 64.15, zoom: 7 },
  { name: 'New York', ar: 'نيويورك', hint: 'United States', lon: -74.0, lat: 40.71, zoom: 9 },
  { name: 'Los Angeles', ar: 'لوس أنجلوس', hint: 'United States', lon: -118.24, lat: 34.05, zoom: 8 },
  { name: 'San Francisco', ar: 'سان فرانسيسكو', hint: 'United States', lon: -122.42, lat: 37.77, zoom: 9 },
  { name: 'Anchorage', ar: 'أنكوريج', hint: 'Alaska, United States', lon: -149.9, lat: 61.22, zoom: 6 },
  { name: 'Mexico City', ar: 'مكسيكو سيتي', hint: 'Mexico', lon: -99.13, lat: 19.43, zoom: 8 },
  { name: 'Lima', ar: 'ليما', hint: 'Peru', lon: -77.04, lat: -12.05, zoom: 8 },
  { name: 'Santiago', ar: 'سانتياغو', hint: 'Chile', lon: -70.67, lat: -33.45, zoom: 8 },
  { name: 'São Paulo', ar: 'ساو باولو', hint: 'Brazil', lon: -46.63, lat: -23.55, zoom: 8 },
];

export const REGIONS: { name: string; ar?: string; hint: string; box: [number, number, number, number] }[] = [
  { name: 'The Gulf', ar: 'الخليج العربي', hint: 'Region', box: [47, 22, 60, 30.5] },
  { name: 'Middle East', ar: 'الشرق الأوسط', hint: 'Region', box: [25, 12, 63, 42] },
  { name: 'South Asia', ar: 'جنوب آسيا', hint: 'Region', box: [60, 5, 98, 37] },
  { name: 'Southeast Asia', ar: 'جنوب شرق آسيا', hint: 'Region', box: [92, -11, 142, 24] },
  { name: 'Japan', ar: 'اليابان', hint: 'Region', box: [128, 30, 146, 46] },
  { name: 'Mediterranean', ar: 'البحر المتوسط', hint: 'Region', box: [-6, 30, 37, 46] },
  { name: 'Caribbean and Gulf of Mexico', ar: 'الكاريبي وخليج المكسيك', hint: 'Region, hurricane season', box: [-98, 9, -59, 31] },
  { name: 'West coast of the Americas', ar: 'الساحل الغربي للأمريكتين', hint: 'Region, Ring of Fire', box: [-130, -45, -65, 62] },
  { name: 'Western Pacific', ar: 'غرب المحيط الهادئ', hint: 'Region, typhoons', box: [110, -5, 165, 40] },
];
