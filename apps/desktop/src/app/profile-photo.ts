/** A picked photo as a small square JPEG `data:` URL, cropped around its centre. */
export async function shrinkPhoto(file: File, size = 256): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const side = Math.min(bitmap.width, bitmap.height);
  const target = Math.min(size, side);
  const canvas = document.createElement("canvas");
  canvas.width = target;
  canvas.height = target;
  const context = canvas.getContext("2d");
  if (!context) {
    bitmap.close();
    throw new Error("no 2D canvas to resize the photo");
  }
  context.drawImage(
    bitmap,
    (bitmap.width - side) / 2,
    (bitmap.height - side) / 2,
    side,
    side,
    0,
    0,
    target,
    target,
  );
  bitmap.close();
  return canvas.toDataURL("image/jpeg", 0.85);
}
