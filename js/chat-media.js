(() => {
async function compressPhoto(file,limit,maxEdge){
 const type=(file?.type||'').toLowerCase();
 if(!file?.size)throw Error('La photo est vide. Reprenez-la.');
 if(!/^image\/(jpe?g|pjpeg|png|webp|heic|heif|avif)$/.test(type)&&
    !((!type||type==='application/octet-stream')&&/\.(jpe?g|png|webp|heic|heif|avif)$/i.test(file.name)))
  throw Error('Choisissez une photo JPG, PNG, WebP ou HEIC.');
 if(file.size>32*1024*1024)throw Error('La photo dépasse 32 Mo. Choisissez une image plus petite.');
 const canvas=document.createElement('canvas');
 let image,url;
 try{
  if(typeof createImageBitmap==='function'){
   try{image=await createImageBitmap(file,{imageOrientation:'from-image'})}catch{}
  }
  if(!image){
   url=URL.createObjectURL(file);
   image=new Image();
   await new Promise((resolve,reject)=>{
    image.onload=resolve;
    image.onerror=()=>reject(Error('Photo illisible sur cet appareil. Exportez-la en JPEG puis réessayez.'));
    image.src=url;
   });
  }
  const w=image.naturalWidth||image.width,h=image.naturalHeight||image.height;
  if(!w||!h)throw Error('Dimensions de la photo invalides.');
  const edge=Math.max(w,h);
  for(let size=Math.min(maxEdge,edge);;size=Math.max(320,Math.floor(size*.78))){
   canvas.width=Math.max(1,Math.round(w*size/edge));
   canvas.height=Math.max(1,Math.round(h*size/edge));
   const ctx=canvas.getContext('2d',{alpha:false});
   if(!ctx)throw Error('Mémoire insuffisante pour préparer la photo.');
   ctx.fillStyle='#fff';
   ctx.fillRect(0,0,canvas.width,canvas.height);
   ctx.imageSmoothingQuality='high';
   ctx.drawImage(image,0,0,canvas.width,canvas.height);
   for(const quality of [.86,.74,.62,.50]){
    const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',quality));
    if(blob?.type==='image/jpeg'&&blob.size>0&&blob.size<=limit)return blob;
    if(!blob||blob.type!=='image/jpeg'||blob.size>limit*2.8)break;
   }
   if(size<=320)break;
  }
  throw Error('Compression impossible. Réessayez avec une photo plus petite.');
 }finally{
  image?.close?.();
  if(url)URL.revokeObjectURL(url);
  canvas.width=canvas.height=0;
 }
}
  window.tourneoCompressChatImage = async file => {
    try{return await compressPhoto(file,1024*1024,1600)}
    catch(err){throw Object.assign(new Error(err.message),{photo:true})}
  };
  window.tourneoChatImagePayload = async file => {
    const blob = await window.tourneoCompressChatImage(file);
    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('Lecture de la photo impossible.'));
      reader.readAsDataURL(blob);
    });
    return { image_mime: blob.type, image_base64: String(dataUrl).split(',')[1] };
  };
})();
