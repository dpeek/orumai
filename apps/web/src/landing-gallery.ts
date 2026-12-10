const viewer = document.querySelector<HTMLDialogElement>("#viewer")!;
const title = viewer.querySelector<HTMLElement>("#viewer-title")!;
const image = viewer.querySelector<HTMLImageElement>("#full-image")!;
const scroller = viewer.querySelector<HTMLElement>(".viewer-body")!;

for (const link of document.querySelectorAll<HTMLAnchorElement>(
  "[data-image-title]",
)) {
  link.addEventListener("click", (event) => {
    if (
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      event.altKey ||
      !viewer.showModal
    )
      return;
    event.preventDefault();
    title.textContent = link.dataset.imageTitle!;
    // Narrow screens open at the message pane or the start of the project table.
    const contentStart = link.classList.contains("mail-window") ? 650 : 278;
    const focusScreenshot = () => {
      scroller.scrollLeft = (image.clientWidth * contentStart) / 1280;
      scroller.scrollTop = 0;
    };
    image.onload = focusScreenshot;
    image.src = link.href;
    image.alt = link.querySelector("img")!.alt;
    viewer.showModal();
    focusScreenshot();
    document.body.classList.add("viewing");
  });
}

viewer.querySelector(".close")!.addEventListener("click", () => viewer.close());
viewer.addEventListener("close", () =>
  document.body.classList.remove("viewing"),
);
viewer.addEventListener("click", (event) => {
  if (event.target === viewer) viewer.close();
});
