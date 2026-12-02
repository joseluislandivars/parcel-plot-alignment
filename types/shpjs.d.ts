declare module "shpjs" {
  const shp: (data: ArrayBuffer) => Promise<GeoJSON.FeatureCollection | GeoJSON.FeatureCollection[]>;
  export default shp;
}
