import {fail} from './lifecycle.mjs';
const clockTime=/^(?:[01]\d|2[0-3]):[0-5]\d$/;
export function parseVkTimeRange(text){
 const m=/^\s*((?:[01]\d|2[0-3]):[0-5]\d)\s*[-–—]\s*((?:[01]\d|2[0-3]):[0-5]\d)\s*$/.exec(text);
 return m?{timeFrom:m[1],timeTo:m[2]}:null;
}
export function normalizeVkRouteFilters(data){
 const timeFrom=data.timeFrom??null,timeTo=data.timeTo??null,maxPrice=data.maxPrice??null;
 if((timeFrom===null)!==(timeTo===null)||timeFrom!==null&&(typeof timeFrom!=='string'||typeof timeTo!=='string'||!clockTime.test(timeFrom)||!clockTime.test(timeTo))||maxPrice!==null&&(!Number.isSafeInteger(maxPrice)||maxPrice<0||maxPrice>100000))
  throw fail('Проверьте время отправления и максимальную цену');
 return {timeFrom,timeTo,maxPrice};
}
// The original trip's local scheduled departure time, including on reverse routes.
// Overnight ranges (22:00–06:00) intentionally include both sides of midnight.
export function matchVkRouteFilters(filter,ride){
 const {time_from:from,time_to:to,max_price:max}=filter;
 if(from!=null&&to!=null){
  if(typeof ride.time!=='string'||!clockTime.test(ride.time))return false;
  if(from<=to?ride.time<from||ride.time>to:ride.time<from&&ride.time>to)return false;
 }
 if(max!=null&&(!Number.isFinite(ride.price)||ride.price>max))return false;
 return true;
}
export function migrateVkRouteFilters(db){
 db.exec(`CREATE TABLE IF NOT EXISTS vk_route_subscription_filters(
  subscription_id TEXT PRIMARY KEY REFERENCES bot_route_subscriptions(id) ON DELETE CASCADE,
  time_from TEXT,time_to TEXT,max_price INTEGER CHECK(max_price IS NULL OR max_price BETWEEN 0 AND 100000),
  CHECK((time_from IS NULL)=(time_to IS NULL)));
 CREATE TRIGGER IF NOT EXISTS vk_route_filters_subscription_deleted AFTER DELETE ON bot_route_subscriptions BEGIN
  DELETE FROM vk_route_subscription_filters WHERE subscription_id=OLD.id;
 END;`);
}
