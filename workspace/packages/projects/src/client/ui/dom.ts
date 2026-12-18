/**
 * Return whether an element is connected, enabled, not inside a hidden/inert/aria-hidden
 * subtree, and (when provided) contained within `container`. Safe in both browsers and jsdom.
 */
export function isElementFocusable(
  element: Element | null | undefined,
  container?: Element | null,
): element is HTMLElement {
  if (element == null) return false;
  const htmlElementCtor =
    element.ownerDocument?.defaultView?.HTMLElement ??
    (typeof HTMLElement === "function" ? HTMLElement : undefined);
  if (htmlElementCtor !== undefined && !(element instanceof htmlElementCtor)) {
    return false;
  }
  const htmlElement = element as HTMLElement;
  if (!htmlElement.isConnected) return false;
  if (container != null && !container.contains(htmlElement)) return false;
  if (htmlElement.matches(":disabled")) return false;
  if (htmlElement.closest('[hidden], [inert], [aria-hidden="true"]') !== null) {
    return false;
  }
  if (
    htmlElement.style.display === "none" ||
    htmlElement.style.visibility === "hidden"
  ) {
    return false;
  }
  return true;
}
