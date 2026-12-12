(() => {
  window.tourneoCompressChatImage = async file => {
    if (!file || !/^image\/(jpeg|png|webp)$/.test(file.type)) throw new Error('Choisis une image JPG, PNG ou WEBP.');
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext('2d', { alpha: false }).drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close?.();
    for (const quality of [0.82, 0.68, 0.54, 0.42]) {
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/webp', quality));
      if (blob?.size && blob.size <= 1024 * 1024) return blob;
    }
    throw new Error('Cette photo reste trop volumineuse après compression. Choisis une image plus légère.');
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
