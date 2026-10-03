/** Four decorative crop marks just outside a frame's corners (frame must be `relative`). */
export function CropMarks() {
  const mark = "pointer-events-none absolute hidden size-4 border-line-strong sm:block";
  return (
    <>
      <span aria-hidden="true" className={`${mark} -top-2 -left-2 border-t border-l`} />
      <span aria-hidden="true" className={`${mark} -top-2 -right-2 border-t border-r`} />
      <span aria-hidden="true" className={`${mark} -bottom-2 -left-2 border-b border-l`} />
      <span aria-hidden="true" className={`${mark} -right-2 -bottom-2 border-r border-b`} />
    </>
  );
}
