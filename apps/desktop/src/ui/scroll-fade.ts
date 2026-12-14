/**
 * Marks the edges of `element` that hide more content (`data-fade-top`, `data-fade-bottom`), which
 * the `.scroll-fade` class fades out. Returns the function that stops tracking.
 */
export function trackScrollEdges(element: HTMLElement): () => void {
  const update = () => {
    const { scrollTop, scrollHeight, clientHeight } = element;
    element.toggleAttribute("data-fade-top", scrollTop > 1);
    element.toggleAttribute("data-fade-bottom", scrollTop + clientHeight < scrollHeight - 1);
  };
  update();
  element.addEventListener("scroll", update, { passive: true });
  // The content grows and shrinks without a scroll: rows load, the window resizes.
  const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
  observer?.observe(element);
  if (element.firstElementChild) observer?.observe(element.firstElementChild);
  return () => {
    element.removeEventListener("scroll", update);
    observer?.disconnect();
  };
}
