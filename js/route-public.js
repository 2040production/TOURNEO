// Adaptateur du service routier public IGN. Aucune commande TOURNEO n'est modifiée.
(() => {
  let nextCall = 0;
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  async function get(url) {
    const now=Date.now(), slot=Math.max(now,nextCall); nextCall=slot+250;
    await sleep(slot-now);
    const response=await fetch(url,{signal:AbortSignal.timeout(30000)});
    if(!response.ok) throw new Error('Service cartographique IGN indisponible ('+response.status+').');
    return response.json();
  }
  const routeCache=new Map();
  async function leg(a,b) {
    const key=[a.lon,a.lat,b.lon,b.lat].join(',');
    if(routeCache.has(key)) return routeCache.get(key);
    const params=new URLSearchParams({resource:'bdtopo-osrm',start:a.lon+','+a.lat,end:b.lon+','+b.lat,profile:'car',optimization:'fastest',geometryFormat:'geojson',distanceUnit:'meter',timeUnit:'second'});
    const data=await get('https://data.geopf.fr/navigation/itineraire?'+params);
    if(!data.geometry?.coordinates?.length || !Number.isFinite(data.duration) || !Number.isFinite(data.distance)) throw new Error('Aucun trajet routier trouvé entre deux adresses.');
    if(routeCache.size>1000) routeCache.clear();
    routeCache.set(key,data); return data;
  }
  window.TourneoPublicRoute = async (path, data) => {
    if(path==='/search') {
      const params=new URLSearchParams({q:data.query,limit:'5'});
      const result=await get('https://data.geopf.fr/geocodage/search?'+params);
      return {results:(result.features||[]).filter(f=>f.geometry?.coordinates).map(f=>({label:f.properties.label,lon:f.geometry.coordinates[0],lat:f.geometry.coordinates[1]}))};
    }
    if(path!=='/plan' || !Array.isArray(data.points) || data.points.length<2 || data.points.length>25) throw new Error('Nombre d’étapes invalide.');
    const points=data.points, order=[0], remaining=new Set(points.slice(1).map((_,i)=>i+1));
    if(data.optimize) {
      const proximity=(a,b)=>Math.hypot((a.lon-b.lon)*Math.cos(a.lat*Math.PI/180),a.lat-b.lat);
      while(remaining.size) {
        const current=points[order.at(-1)];
        const candidates=[...remaining].sort((a,b)=>proximity(current,points[a])-proximity(current,points[b])).slice(0,5);
        const costs=await Promise.all(candidates.map(async i=>{
          try { return {i,time:(await leg(current,points[i])).duration}; }
          catch { return {i,time:Infinity}; }
        }));
        costs.sort((a,b)=>a.time-b.time);
        if(!Number.isFinite(costs[0].time)) throw new Error('Aucun trajet routier trouvé vers les étapes restantes.');
        const nearest=costs[0].i;
        order.push(nearest); remaining.delete(nearest);
      }
    } else for(let i=1;i<points.length;i++) order.push(i);
    const legs=[], coordinates=[]; let distance=0,duration=0;
    for(let i=1;i<order.length;i++) {
      const part=await leg(points[order[i-1]],points[order[i]]);
      const line=part.geometry.coordinates;
      coordinates.push(...(coordinates.length?line.slice(1):line));
      legs.push({distance:part.distance,duration:part.duration}); distance+=part.distance; duration+=part.duration;
    }
    return {order,legs,distance,duration,geometry:{type:'LineString',coordinates}};
  };
})();
