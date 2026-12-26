import type {AppLanguage, PlaceResult} from '../types/navigation';

export type PlacePhotoCategory =
  | 'restaurant'
  | 'mall'
  | 'shop'
  | 'airport'
  | 'hotel'
  | 'fuel'
  | 'hospital'
  | 'toilet'
  | 'rest_area'
  | 'landmark';

export const FALLBACK_PLACE_PHOTOS: Record<PlacePhotoCategory, string> = {
  restaurant: '/src/assets/images/poi_restaurant_1798001805500.jpg',
  mall: '/src/assets/images/poi_mall_1798001805860.jpg',
  shop: '/src/assets/images/poi_mall_1798001805860.jpg',
  airport: '/src/assets/images/poi_landmark_1798001807372.jpg',
  hotel: '/src/assets/images/poi_hotel_1798001806420.jpg',
  fuel: '/src/assets/images/poi_fuel_1798001806391.jpg',
  hospital: '/src/assets/images/poi_hospital_1798001806845.jpg',
  toilet: '/src/assets/images/poi_fuel_1798001806391.jpg',
  rest_area: '/src/assets/images/poi_fuel_1798001806391.jpg',
  landmark: '/src/assets/images/poi_landmark_1798001807372.jpg',
};

const CATEGORY_LABELS: Record<PlacePhotoCategory, {ms: string; en: string}> = {
  restaurant: {ms: 'Kedai Makan', en: 'Restaurant'},
  mall: {ms: 'Pusat Beli-Belah', en: 'Shopping Mall'},
  shop: {ms: 'Kedai & Runcit', en: 'Shop & Store'},
  airport: {ms: 'Lapangan Terbang', en: 'Airport'},
  hotel: {ms: 'Hotel & Penginapan', en: 'Hotel & Stay'},
  fuel: {ms: 'Stesen Minyak', en: 'Petrol Station'},
  hospital: {ms: 'Hospital & Klinik', en: 'Hospital & Clinic'},
  toilet: {ms: 'Tandas Awam', en: 'Restroom / Toilet'},
  rest_area: {ms: 'R&R / Hentian', en: 'Rest Area / R&R'},
  landmark: {ms: 'Lokasi & Mercu Tanda', en: 'Place & Landmark'},
};

export function classifyPlacePhotoCategory(
  place: Pick<PlaceResult, 'name' | 'displayName' | 'type' | 'category'>,
): PlacePhotoCategory {
  const meta = `${place.type || ''} ${place.category || ''}`.toLowerCase();
  const text = `${place.name || ''} ${place.displayName || ''} ${meta}`.toLowerCase();

  // Check airport / aviation terminal first
  if (
    /(aeroway|aerodrome|airport|terminal|helipad)/.test(meta) ||
    /\b(airport|lapangan terbang|klia|klia2|subang sky|senai|terminal|aerodrome|airfield|penang international|langkawi international|kkia|kuching international)\b/.test(text)
  ) {
    return 'airport';
  }

  // Check public toilet / restroom
  if (
    /(toilets|toilet|restroom|washroom|wc)/.test(meta) ||
    /\b(tandas|toilet|toilets|restroom|washroom|wc|bilik air)\b/.test(text)
  ) {
    return 'toilet';
  }

  // Check rest area / R&R / layby / stopover
  if (
    /(rest_area|services|picnic_site|layby)/.test(meta) ||
    /\b(r&r|r & r|kawasan rehat|hentian sebelah|hentian|tempat berhenti|rest area|layby|lay-by|service area|rsa)\b/.test(text)
  ) {
    return 'rest_area';
  }

  // Check food / dining
  if (
    /(restaurant|cafe|fast_food|food_court|bakery|ice_cream|bar|pub|bistro|eatery|canteen)/.test(meta) ||
    /\b(restoran|restaurant|kedai makan|warung|kopitiam|mamak|kafe|cafe|bakery|bistro|mcdonald|kfc|starbucks|subway|pizza|sushi|nasi|mee|sate|burger|roti|ayam|food court|medan selera|dapur|teh tarik|makan)\b/.test(text)
  ) {
    return 'restaurant';
  }

  // Check fuel / petrol station
  if (
    /(fuel|charging_station|gas)/.test(meta) ||
    /\b(petronas|shell|petron|caltex|bhp|bhpetrol|stesen minyak|petrol|fuel|gas station|charging station|ev charger)\b/.test(text)
  ) {
    return 'fuel';
  }

  // Check hospital / clinic / pharmacy
  if (
    /(hospital|clinic|doctors|dentist|pharmacy|veterinary|health|medical)/.test(meta) ||
    /\b(hospital|klinik|clinic|farmasi|pharmacy|poliklinik|pusat perubatan|medical centre|medical center|kesihatan|dental|pergigian|guardian|watsons)\b/.test(text)
  ) {
    return 'hospital';
  }

  // Check hotel / accommodation
  if (
    /(hotel|motel|hostel|resort|guest_house|chalet|apartment|inn|camp_site|lodging)/.test(meta) ||
    /\b(hotel|resort|homestay|hostel|motel|chalet|inn|penginapan|suites|lodge|hilton|marriott|hyatt|shangri-la|sheraton|dorsett|ibis|tune hotel)\b/.test(text)
  ) {
    return 'hotel';
  }

  // Check large shopping mall / hypermarket
  if (
    /(mall|department_store|hypermarket)/.test(meta) ||
    /\b(mall|plaza|kompleks|pusat beli-belah|shopping|mid valley|pavilion|suria klcc|sunway pyramid|one utama|1 utama|ioi|aeon|lotus|mydin|giant|econsave|supermarket|hypermarket|bazar|bazaar|uptown|outlet|avenue|galleria|square|emporium)\b/.test(text)
  ) {
    return 'mall';
  }

  // Check convenience / retail shop / mart
  if (
    /(shop|convenience|retail|clothes|electronics|supermarket|marketplace|kiosk|grocery|hardware|books|mobile_phone)/.test(meta) ||
    /\b(kedai|shop|store|minimart|mini market|7-eleven|7 eleven|kk mart|99 speedmart|speedmart|familymart|family mart|mynews|pasar mini|mart|runcit|grocery|boutique|pasar)\b/.test(text)
  ) {
    return 'shop';
  }

  return 'landmark';
}

export function getFallbackPlacePhoto(
  place: Pick<PlaceResult, 'name' | 'displayName' | 'type' | 'category'>,
): string {
  return FALLBACK_PLACE_PHOTOS[classifyPlacePhotoCategory(place)];
}

export function getPlaceCategoryLabel(
  place: Pick<PlaceResult, 'name' | 'displayName' | 'type' | 'category'>,
  language: AppLanguage,
): string {
  const cat = classifyPlacePhotoCategory(place);
  return CATEGORY_LABELS[cat][language];
}
