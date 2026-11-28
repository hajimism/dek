import { readFileSync } from "node:fs";
import type { Browser, BrowserContext, Page } from "playwright";
import { findMisalignments } from "./alignment.ts";
import { freezeTransition, loadVideoDoc } from "./capture-go.ts";
import { measureFill } from "./fill.ts";
import { finishBeat } from "./finish-beat.ts";
import { findLineBreaks, measureTextFlowsInPage } from "./line-break.ts";
import {
  crossesEdge,
  findClippedText,
  findCollisions,
  findOverflows,
  type OverflowOrigin,
  samePlace,
} from "./overflow.ts";
import { visitInPages } from "./page-pool.ts";
import {
  keepOnlyTextInPage,
  PDF_JPEG_QUALITY,
  PDF_SLIDES,
  PDF_TEXT_CSS,
  pdfPictureType,
  photoSharesInPage,
  setSlidePictureInPage,
  slideBoxesInPage,
} from "./pdf-text.ts";
import type {
  ContrastFinding,
  ContrastOrigin,
  DoneResponse,
  MorphRequest,
  MotionRequest,
  MotionResponse,
  PagesRequest,
  PagesResponse,
  PdfRequest,
  PptxCompareRequest,
  PptxCompareResponse,
  PptxPictureFile,
  PptxRequest,
  PptxResponse,
  ResponseTo,
  VisualPage,
  VisualRequest,
} from "./playwright.ts";
import { captureMotion } from "./playwright-motion.ts";
import { renderSheets } from "./playwright-sheet.ts";
import { comparePptxInPage } from "./pptx-compare-page.ts";
import { mapPictures } from "./pptx-package.ts";
import {
  describePptxPicturesInPage,
  hidePptxLiftedInPage,
  measurePptxPaintInPage,
  measurePptxThemeInPage,
  PPTX_PSEUDO_ATTR,
  pptxFontProbesInPage,
  pptxPictureEmptyInPage,
  pptxSlideColorInPage,
  pptxSvgInPage,
  SVG_CHECKED,
  SVG_PAINT,
  showOnlyPptxNodeInPage,
} from "./pptx-paint.ts";
import { planPptxLayers, pptxPageFacts } from "./pptx-plan.ts";
import {
  measurePptxSpecInPage,
  type PptxSpecPart,
  SPEC_NODE_ATTR,
  type SpecPage,
  type SpecPageNode,
  showPptxSpecNodeInPage,
} from "./pptx-spec-page.ts";
import {
  measurePptxGlyphsInPage,
  measurePptxPlainLinesInPage,
  measurePptxTextsInPage,
  PPTX_FACE_ATTR,
  type PptxFaceProbe,
  type PptxPageTexts,
  pptxFaceProbesInPage,
} from "./pptx-text.ts";
import { colorLeavesPicture, type PptxPageTheme } from "./pptx-theme.ts";
import {
  type PptxFace,
  type PptxTypeAnswers,
  pptxFaceNames,
  pptxNameProbes,
  pptxSideProbes,
  pptxTypeRequests,
  setPptxTexts,
} from "./pptx-type.ts";
import { pseudoElementBoxes, pseudoTextBoxes, pseudoTextPieces } from "./pseudo-text.ts";
import { replaceFile } from "./safe-fs.ts";
import { motionSheets } from "./sheet.ts";
import {
  type Box,
  measureSlideInPage,
  SLIDE_CSS_ID,
  type SlideMeasure,
  unmarkPseudoTextsInPage,
} from "./slide-measure.ts";
import { contrastThreshold, measureGlyphBoxes, measurePageTextContrasts } from "./text-contrast.ts";

/**
 * Answers a visual request in a running browser: what the Playwright worker
 * does between launching Chromium and writing its JSON. Findings keep the
 * order of the request's pages.
 */
export async function runVisualRequest<R extends VisualRequest>(
  browser: Browser,
  request: R,
): Promise<ResponseTo<R>> {
  // A PPTX's and a PDF's pictures are shown full screen, so they are drawn at twice the slide's
  // size. A deck is self-contained (DEK020), so the page needs no network, and a ref's slide
  // scripts get none.
  const context = await browser.newContext({
    viewport: request.viewport,
    offline: true,
    ...(request.kind === "pptx" || request.kind === "pdf" ? { deviceScaleFactor: 2 } : {}),
  });
  try {
    return (await answer(context, request)) as ResponseTo<R>;
  } finally {
    await context.close();
  }
}

function answer(context: BrowserContext, request: VisualRequest) {
  switch (request.kind) {
    case "pages":
      return visitPages(context, request);
    case "pdf":
      return printPdf(context, request);
    case "morph":
      return shootMorph(context, request);
    case "motion":
      return shootMotion(context, request);
    case "pptx":
      return shootPptx(context, request);
    case "pptx-compare":
      return comparePptx(context, request);
    default: {
      const unknown: never = request;
      throw new Error(`unknown visual request ${JSON.stringify(unknown)}`);
    }
  }
}

/**
 * The whole print document as one PDF, a page per slide: each slide shot as print draws it, then
 * printed as that picture with its text laid over it, unseen.
 */
async function printPdf(context: BrowserContext, request: PdfRequest): Promise<DoneResponse> {
  const page = await context.newPage();
  await page.setContent(request.html, { waitUntil: "load" });
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.emulateMedia({ media: "print" });
  // A slide that shows photographs is shot as a JPEG too, and kept as one where it is smaller.
  const shares = await page.evaluate(photoSharesInPage, PDF_SLIDES);
  const pictures: string[] = [];
  for (const [index, clip] of (await page.evaluate(slideBoxesInPage, PDF_SLIDES)).entries()) {
    const share = shares[index] ?? 0;
    const png = await page.screenshot({ clip, fullPage: true });
    const jpeg =
      pdfPictureType({ png: png.length, jpeg: 0 }, share) === "jpeg"
        ? await page.screenshot({ clip, fullPage: true, type: "jpeg", quality: PDF_JPEG_QUALITY })
        : undefined;
    const kept =
      jpeg && pdfPictureType({ png: png.length, jpeg: jpeg.length }, share) === "jpeg"
        ? { type: "jpeg", data: jpeg }
        : { type: "png", data: png };
    pictures.push(`data:image/${kept.type};base64,${kept.data.toString("base64")}`);
  }
  await page.evaluate(keepOnlyTextInPage, { selector: PDF_SLIDES, css: PDF_TEXT_CSS });
  for (const [index, picture] of pictures.entries()) {
    await page.evaluate(setSlidePictureInPage, { selector: PDF_SLIDES, index, picture });
  }
  const pdf = await page.pdf({
    width: `${request.viewport.width}px`,
    height: `${request.viewport.height}px`,
    printBackground: true,
    margin: { top: "0", right: "0", bottom: "0", left: "0" },
  });
  // Put in place whole: a print that fails or is stopped leaves the PDF that was there.
  replaceFile(request.pdfPath, pdf);
  return {};
}

/**
 * Each slide's text and paint measured; what is laid over the picture planned, each picture
 * drawn alone, and the slide shot without what was laid over it, page by page.
 */
async function shootPptx(context: BrowserContext, request: PptxRequest): Promise<PptxResponse> {
  // The face a font stack draws a kind of character in is the same on every slide of a deck.
  const faces = new Map<string, string>();
  const slides = await visitInPages(
    request.pages,
    () => context.newPage(),
    async (page, pageReq) => {
      await page.setContent(pageReq.html, { waitUntil: "load" });
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      // The spec is read first, while the page is as the browser drew it.
      const spec = pageReq.spec ? await shootPptxSpec(page, pageReq.spec) : undefined;
      const paint = {
        ...(await page.evaluate(measurePptxPaintInPage)),
        described: await page.evaluate(describePptxPicturesInPage),
      };
      // What the pseudo-elements write, as Chromium laid it out, each with where it paints.
      const painted = new Map(paint.pseudos.map((each) => [`${each.host}::${each.pseudo}`, each]));
      const pieces = (await pseudoTextPieces(page, PPTX_PSEUDO_ATTR)).flatMap((piece) => {
        const key = painted.get(`${piece.host}::${piece.pseudo}`)?.key;
        return key ? [{ ...piece, key }] : [];
      });
      const measured = await page.evaluate(measurePptxTextsInPage, pieces);
      const texts = setPptxTexts(measured, await typeAnswers(page, measured, faces));
      const placed = await pseudoElementBoxes(page, PPTX_PSEUDO_ATTR, "border", [
        "before",
        "after",
        "marker",
      ]);
      const plan = planPptxLayers(pptxPageFacts(paint, texts, placed));

      const files = new Map<number, PptxPictureFile>();
      for (const [index, node] of plan.lifted.pictures.entries()) {
        const measured = paint.nodes[node];
        const rect =
          (measured?.paint?.kind === "picture" ? measured.paint.extent : undefined) ??
          measured?.rect;
        if (!rect) {
          continue;
        }
        const svg = await page.evaluate(pptxSvgInPage, {
          node,
          paint: SVG_PAINT,
          checked: SVG_CHECKED,
        });
        const png = pageReq.screenshotPath.replace(/\.png$/, `-${index + 1}.png`);
        await page.evaluate(showOnlyPptxNodeInPage, node);
        await page.screenshot({
          path: png,
          omitBackground: true,
          clip: {
            x: paint.origin.left + rect.left,
            y: paint.origin.top + rect.top,
            width: rect.right - rect.left,
            height: rect.bottom - rect.top,
          },
        });
        await page.evaluate(showOnlyPptxNodeInPage, null);
        files.set(node, svg === undefined ? { png } : { png, svg });
      }
      const layers = mapPictures(plan.layers, ({ node, ...picture }) => ({
        ...picture,
        ...(files.get(node) ?? { png: "" }),
      }));
      // With the background PowerPoint's, the slide is shot on nothing, and a picture with
      // nothing left in it is no picture.
      let { background } = plan;
      const under = background !== undefined && plan.backgroundImage === true;
      await page.evaluate(hidePptxLiftedInPage, {
        ...plan.lifted,
        background: background !== undefined && !under,
      });
      let shot: Buffer;
      if (under) {
        // The color under pictures that stay drawn is PowerPoint's unless the picture packs
        // much worse without it: it is shot both ways, and on its color again where it does.
        const onColor = await page.screenshot({ fullPage: false });
        await page.evaluate(pptxSlideColorInPage, false);
        shot = await page.screenshot({
          path: pageReq.screenshotPath,
          fullPage: false,
          omitBackground: true,
        });
        if (!colorLeavesPicture(onColor.length, shot.length)) {
          await page.evaluate(pptxSlideColorInPage, true);
          shot = await page.screenshot({ path: pageReq.screenshotPath, fullPage: false });
          background = undefined;
        }
      } else {
        shot = await page.screenshot({
          path: pageReq.screenshotPath,
          fullPage: false,
          ...(background ? { omitBackground: true } : {}),
        });
      }
      const empty =
        background !== undefined &&
        (await page.evaluate(
          pptxPictureEmptyInPage,
          `data:image/png;base64,${shot.toString("base64")}`,
        ));
      return {
        slug: pageReq.slug,
        description: plan.description,
        layers,
        picture: !empty,
        ...(background ? { background } : {}),
        theme: await pageTheme(page),
        ...(spec ?? {}),
      };
    },
  );
  return { slides };
}

/** Each pair of pictures side by side, with where they differ marked, and how far apart. */
async function comparePptx(
  context: BrowserContext,
  request: PptxCompareRequest,
): Promise<PptxCompareResponse> {
  const page = await context.newPage();
  const compared: PptxCompareResponse["compared"] = [];
  try {
    for (const pair of request.pairs) {
      const url = (path: string) =>
        `data:image/png;base64,${readFileSync(path).toString("base64")}`;
      const answer = await page.evaluate(comparePptxInPage, {
        ...request.viewport,
        browser: url(pair.browser),
        renderer: url(pair.renderer),
      });
      // The folder is one the caller made inside the project.
      replaceFile(pair.out, Buffer.from(answer.png.slice(answer.png.indexOf(",") + 1), "base64"));
      compared.push({ difference: answer.difference, differing: answer.differing });
    }
  } finally {
    await page.close();
  }
  return { compared };
}

/**
 * The slide as the browser drew it, what it is made of, and each part a shape cannot draw, alone
 * and without its text: what an agent needs to build the slide again (`dekc pptx spec`).
 */
async function shootPptxSpec(
  page: Page,
  { shot, parts: prefix }: { shot: string; parts: string },
): Promise<{ outline?: SpecPage; parts: PptxSpecPart[] }> {
  await page.screenshot({ path: shot, fullPage: false });
  const outline = await page.evaluate(measurePptxSpecInPage);
  const parts: PptxSpecPart[] = [];
  if (!outline) {
    return { parts };
  }
  // What a pseudo-element writes with a counter, and where its box lies, as Chromium laid it out.
  const pieces = await pseudoTextPieces(page, SPEC_NODE_ATTR);
  const boxes = await pseudoElementBoxes(page, SPEC_NODE_ATTR, "border", ["before", "after"]);
  const crops: Array<{
    index: number;
    pseudo?: "before" | "after";
    rect: SpecPageNode["rect"];
    alone: boolean;
  }> = [];
  const walk = (node: SpecPageNode) => {
    for (const mark of node.marks ?? []) {
      const own = pieces.filter(
        (piece) => piece.host === String(node.index) && piece.pseudo === mark.pseudo,
      );
      if (own.length > 0) {
        const left = Math.min(...own.map((piece) => piece.x));
        const top = Math.min(...own.map((piece) => piece.y));
        mark.text = own.map((piece) => piece.text).join("");
        mark.lines = new Set(own.map((piece) => Math.round(piece.y))).size;
        mark.rect = {
          x: left - outline.origin.left,
          y: top - outline.origin.top,
          width: Math.max(...own.map((piece) => piece.x + piece.width)) - left,
          height: Math.max(...own.map((piece) => piece.y + piece.height)) - top,
        };
      }
      // What it paints lies in its own box, which may reach past its host's.
      const box = boxes.get(`${node.index}::${mark.pseudo}`);
      if (mark.paint && box) {
        mark.rect = {
          x: box.left - outline.origin.left,
          y: box.top - outline.origin.top,
          width: box.right - box.left,
          height: box.bottom - box.top,
        };
        if (mark.paint.drawn) {
          crops.push({ index: node.index, pseudo: mark.pseudo, rect: mark.rect, alone: true });
        }
      }
    }
    if (node.picture) {
      // A picture is drawn whole; paint a shape cannot draw is drawn without what it holds.
      const alone = node.picture === "drawn" || node.picture === "background";
      crops.push({ index: node.index, rect: node.rect, alone });
    }
    node.children.forEach(walk);
  };
  walk(outline.slide);
  for (const { index, pseudo, rect, alone } of crops) {
    if (rect.width < 1 || rect.height < 1) {
      continue;
    }
    const png = `${prefix}${index}${pseudo ? `-${pseudo}` : ""}.png`;
    // The slide's own pseudo-elements are its backdrop's paint; another node's are nodes.
    const marks = index !== outline.slide.index;
    await page.evaluate(showPptxSpecNodeInPage, {
      index,
      alone,
      marks,
      ...(pseudo ? { pseudo } : {}),
    });
    const left = Math.max(0, outline.origin.left + rect.x);
    const top = Math.max(0, outline.origin.top + rect.y);
    await page.screenshot({
      path: png,
      omitBackground: true,
      clip: { x: left, y: top, width: rect.width, height: rect.height },
    });
    parts.push({ node: index, ...(pseudo ? { pseudo } : {}), png });
  }
  await page.evaluate(showPptxSpecNodeInPage, null);
  await page.evaluate((attr) => {
    for (const element of document.querySelectorAll(`[${attr}]`)) {
      element.removeAttribute(attr);
    }
  }, SPEC_NODE_ATTR);
  return { outline, parts };
}

/**
 * What the slide says of the deck's theme: its color tokens, and each font token as the
 * `font-family` it is and the faces Chromium drew Latin and East Asian text in with it. Measured
 * after the slide's last shot, since it puts text in the page to measure.
 */
async function pageTheme(page: Page): Promise<PptxPageTheme> {
  const { colors, families } = await page.evaluate(measurePptxThemeInPage);
  await page.evaluate(pptxFontProbesInPage, true);
  const faces = await platformFaces(page, "data-dek-pptx-probe");
  await page.evaluate(pptxFontProbesInPage, false);
  const fonts: PptxPageTheme["fonts"] = {};
  for (const token of ["title", "body"] as const) {
    const family = families[token];
    const latin = faces.get(`${token}-latin`)?.family;
    if (family !== undefined && latin !== undefined) {
      fonts[token] = { family, latin, ea: faces.get(`${token}-ea`)?.family ?? latin };
    }
  }
  return { colors, fonts };
}

/**
 * What the page says of the slide's text for it to be set again: the face that drew each kind of
 * character in each font, asked once a deck, each character's width alone, with the text's
 * features and without them, and each line set again plainly.
 */
async function typeAnswers(
  page: Page,
  texts: PptxPageTexts,
  known: Map<string, string>,
): Promise<PptxTypeAnswers> {
  const requests = pptxTypeRequests(texts);
  // A font's Latin, its East Asian text, or one character of another kind, whatever the slide.
  const keyOf = (probe: (typeof requests.faces)[number]) =>
    `${JSON.stringify(probe.use)} ${probe.id.slice(probe.id.indexOf(":") + 1)}`;
  const asked = requests.faces.filter((probe) => !known.has(keyOf(probe)));
  if (asked.length > 0) {
    const ask = async (probes: PptxFaceProbe[]): Promise<Map<string, PptxFace>> => {
      await page.evaluate(pptxFaceProbesInPage, probes);
      const found = await platformFaces(page, PPTX_FACE_ATTR);
      await page.evaluate(pptxFaceProbesInPage, null);
      return found;
    };
    // Each text as it is set, and at the other weights on its side of bold; then, where its
    // family drew several faces there, each name its own face may go by (ADR 100).
    const drawn = await ask([...asked, ...pptxSideProbes(asked)]);
    const names = pptxNameProbes(asked, drawn);
    const named = names.length > 0 ? await ask(names) : new Map<string, PptxFace>();
    const written = pptxFaceNames(asked, drawn, named);
    for (const probe of asked) {
      const face = written.get(probe.id);
      if (face !== undefined) {
        known.set(keyOf(probe), face);
      }
    }
  }
  const faces = new Map<string, string>();
  for (const probe of requests.faces) {
    const face = known.get(keyOf(probe));
    if (face !== undefined) {
      faces.set(probe.id, face);
    }
  }
  return {
    faces,
    glyphs: await page.evaluate(measurePptxGlyphsInPage, requests.glyphs),
    lines: await page.evaluate(measurePptxPlainLinesInPage, requests.lines),
  };
}

/**
 * The font Chromium drew each element marked with `attr` in, by the attribute's value: the one
 * that drew most of its glyphs, as the DevTools protocol reports it. A theme names a stack, or
 * only `sans-serif`; this is the face that was found.
 */
async function platformFaces(page: Page, attr: string): Promise<Map<string, PptxFace>> {
  const fonts = new Map<string, PptxFace>();
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send("DOM.enable");
    await cdp.send("CSS.enable");
    const { root } = (await cdp.send("DOM.getDocument", { depth: -1 })) as {
      root: { nodeId: number };
    };
    const { nodeIds } = (await cdp.send("DOM.querySelectorAll", {
      nodeId: root.nodeId,
      selector: `[${attr}]`,
    })) as { nodeIds: number[] };
    for (const nodeId of nodeIds) {
      const { attributes } = (await cdp.send("DOM.getAttributes", { nodeId })) as {
        attributes: string[];
      };
      const value = attributes[attributes.indexOf(attr) + 1];
      const { fonts: used } = (await cdp.send("CSS.getPlatformFontsForNode", { nodeId })) as {
        fonts: Array<{
          familyName: string;
          postScriptName?: string;
          isCustomFont?: boolean;
          glyphCount: number;
        }>;
      };
      const main = [...used].sort((a, b) => b.glyphCount - a.glyphCount)[0];
      if (main && value !== undefined) {
        fonts.set(value, {
          family: main.familyName,
          postScript: main.postScriptName ?? "",
          custom: main.isCustomFont ?? false,
        });
      }
    }
  } finally {
    await cdp.detach();
  }
  return fonts;
}

/** The move between two slides, frozen at a moment and shot. */
async function shootMorph(context: BrowserContext, request: MorphRequest): Promise<DoneResponse> {
  const page = await context.newPage();
  await loadVideoDoc(page, request.html);
  await freezeTransition(page, request.morph);
  await page.screenshot({ path: request.screenshotPath, fullPage: false });
  return {};
}

/** A slide's beats in motion, then the sheets that tile them. */
async function shootMotion(
  context: BrowserContext,
  request: MotionRequest,
): Promise<MotionResponse> {
  const motion = await captureMotion(await context.newPage(), request.html, request.motion);
  const sheets = await renderSheets(
    motionSheets(motion, {
      slide: request.viewport,
      title: request.motion.title,
      dir: request.motion.dir,
    }),
    () => context.newPage(),
  );
  return { motion, sheets };
}

/** Every page measured and shot as the request asks; then its sheets. */
async function visitPages(context: BrowserContext, request: PagesRequest): Promise<PagesResponse> {
  const found = await visitInPages(
    request.pages,
    () => context.newPage(),
    (page, pageReq) => visitPage(page, pageReq, request),
  );
  // Sheets come last: they tile what the pages above just wrote.
  if (request.sheets && request.sheets.length > 0) {
    await renderSheets(request.sheets, () => context.newPage());
  }
  return {
    overflows: found.flatMap((page) => page.overflows),
    contrasts: found.flatMap((page) => page.contrasts),
    drawErrors: found.flatMap((page) => page.drawErrors ?? []),
    collisions: found.flatMap((page) => page.collisions ?? []),
    fills: found.flatMap((page) => page.fills ?? []),
    lineBreaks: found.flatMap((page) => page.lineBreaks ?? []),
    misalignments: found.flatMap((page) => page.misalignments ?? []),
  };
}

/** A contrast finding below its threshold, with the key of the text it came from. */
type Failing = { finding: ContrastFinding; key: string };

/**
 * An overflow found on the page, with the index of the element that crosses the edge: the
 * frame's, or an ancestor's that cuts the element's text off.
 */
type Crossing = { finding: PagesResponse["overflows"][number]; element: number; frame: Box };

/**
 * One text the page draws: an element's own, or one a pseudo-element draws. `key` finds the same
 * text again when the page is measured a second time.
 */
type PageText = {
  key: string;
  /** For text a pseudo-element draws: its host's mark and which pseudo-element it is. */
  pseudo?: { host: string; pseudo: "before" | "after" };
  rects: Box[];
  opacity: number;
  fontSize: number;
  fontWeight: number;
  box: string;
  text?: string;
};

/** Every text on the page, each measured once: an ancestor's sample would repeat its children's. */
async function pageTexts(page: Page, measured: SlideMeasure): Promise<PageText[]> {
  const own = measured.elements.flatMap((element, index): PageText[] =>
    element.ownText && !element.decorative
      ? [
          {
            key: String(index),
            rects: element.textRects,
            opacity: element.opacity,
            fontSize: element.fontSize,
            fontWeight: element.fontWeight,
            box: element.box,
            ...(element.text ? { text: element.text } : {}),
          },
        ]
      : [],
  );
  if (measured.pseudoTexts.length === 0) {
    return own;
  }
  const boxes = await pseudoTextBoxes(page);
  const pseudo = measured.pseudoTexts.flatMap(({ host, pseudo, ...text }): PageText[] => {
    const key = `${host}::${pseudo}`;
    const rect = boxes.get(key);
    return rect ? [{ key, pseudo: { host, pseudo }, rects: [rect], ...text }] : [];
  });
  return [...own, ...pseudo];
}

/**
 * The texts drawn over each other. Each text in a pair the boxes suggest is looked at again as it
 * shows, drawn alone. A pseudo-element's, whose box can be far wider than its words as a
 * full-width running head's is, is looked at with the box its glyphs cover. One none of whose
 * glyphs shows was replaced when the text it crosses takes its place, as a count-up's next number
 * does, and collides with nothing; under anything else, such as a callout laid over a label, the
 * audience loses it, and it collides where it is laid out.
 */
async function textCollisions(page: Page, texts: PageText[]): Promise<Array<[PageText, PageText]>> {
  const candidates = findCollisions(texts);
  const paired = [...new Set(candidates.flat())];
  if (paired.length === 0) {
    return candidates;
  }
  const glyphs = await measureGlyphBoxes(
    page,
    paired.map(({ key, pseudo, rects }) =>
      pseudo ? { ...pseudo, rects } : { element: Number(key), rects },
    ),
  );
  const glyphOf = new Map(paired.map((text, at) => [text, glyphs[at]]));
  const drawn = (text: PageText): PageText => {
    const glyph = glyphOf.get(text);
    return glyph && text.pseudo ? { ...text, rects: [glyph] } : text;
  };
  return candidates.filter(([a, b]) =>
    !glyphOf.get(a) || !glyphOf.get(b)
      ? !samePlace(a, b)
      : findCollisions([drawn(a), drawn(b)]).length > 0,
  );
}

/** How each text measures against what it is drawn on, in the order of `texts`. */
function textContrasts(page: Page, texts: PageText[]) {
  return measurePageTextContrasts(
    page,
    texts.map(({ rects, opacity }) => ({ rects, opacity })),
  );
}

/** Measures one page as `actions` asks, and shoots it when it names a `screenshotPath`. */
async function visitPage(
  page: Page,
  pageReq: VisualPage,
  { actions, viewport }: Pick<PagesRequest, "actions" | "viewport">,
): Promise<PagesResponse> {
  const response: PagesResponse = {
    overflows: [],
    contrasts: [],
    collisions: [],
    fills: [],
    lineBreaks: [],
    misalignments: [],
  };
  const failing: Failing[] = [];
  const crossing: Crossing[] = [];
  await page.setContent(pageReq.html, { waitUntil: "load" });
  const { slug, step } = pageReq;
  response.drawErrors = await page.evaluate(() => window.__dekDrawErrors ?? []);
  if (actions.length > 0) {
    const measured = await page.evaluate(measureSlideInPage);
    const texts = await pageTexts(page, measured);
    // The audience sees the frame: a slide its CSS makes taller or scales up is cut to it.
    const frame = measured.slideBox && {
      left: Math.max(measured.slideBox.left, 0),
      top: Math.max(measured.slideBox.top, 0),
      right: Math.min(measured.slideBox.right, viewport.width),
      bottom: Math.min(measured.slideBox.bottom, viewport.height),
    };
    if (actions.includes("fill") && frame) {
      response.fills?.push({ slug, step, ...measureFill(frame, measured.elements) });
    }
    if (actions.includes("alignment")) {
      for (const { element, other, ...miss } of findMisalignments(measured.elements)) {
        const [one, two] = [measured.elements[element], measured.elements[other]];
        response.misalignments?.push({
          slug,
          step,
          box: one?.box ?? "",
          ...(one?.text ? { text: one.text } : {}),
          other: two?.box ?? "",
          ...(two?.text ? { otherText: two.text } : {}),
          ...miss,
        });
      }
    }
    if (actions.includes("breaks")) {
      const { wordBreak, flows } = await page.evaluate(measureTextFlowsInPage);
      const textWraps = new Map(flows.map((flow) => [flow.element, flow.textWrap]));
      for (const { element, ...found } of findLineBreaks(flows)) {
        const el = measured.elements[element];
        response.lineBreaks?.push({
          slug,
          step,
          box: el?.box ?? "",
          ...(el?.text ? { text: el.text } : {}),
          ...found,
          wordBreak,
          textWrap: textWraps.get(element) ?? "wrap",
        });
      }
    }
    if (actions.includes("overflow") && frame) {
      for (const { element, ...overflow } of [
        ...findOverflows(frame, measured.elements),
        ...findClippedText(measured.elements),
      ]) {
        const finding = { slug, step, ...overflow };
        response.overflows.push(finding);
        crossing.push({ finding, element, frame });
      }
      for (const [one, other] of await textCollisions(page, texts)) {
        response.collisions?.push({
          slug,
          step,
          box: one.box,
          ...(one.text ? { text: one.text } : {}),
          other: other.box,
          ...(other.text ? { otherText: other.text } : {}),
        });
      }
    }
    if (actions.includes("contrast")) {
      const measuredTexts = await textContrasts(page, texts);
      texts.forEach((text, at) => {
        const contrast = measuredTexts[at];
        if (!contrast) {
          return;
        }
        const finding: ContrastFinding = {
          slug,
          step,
          ratio: contrast.ratio,
          fontSize: text.fontSize,
          fontWeight: text.fontWeight,
          box: text.box,
          ...(text.text ? { text: text.text } : {}),
          fg: `rgb(${contrast.fg.join(", ")})`,
          bg: `rgb(${contrast.bg.join(", ")})`,
        };
        response.contrasts.push(finding);
        if (finding.ratio < contrastThreshold(finding)) {
          failing.push({ finding, key: text.key });
        }
      });
    }
  }
  if (pageReq.screenshotPath) {
    await page.screenshot({ path: pageReq.screenshotPath, fullPage: false });
  }
  // After the shot: what follows takes the page apart, and it is not put back.
  await attributeFindings(page, { failing, crossing });
  await page.evaluate(unmarkPseudoTextsInPage);
  return response;
}

/**
 * Says what brought each finding about, by taking the page apart one layer at a time and
 * measuring again: first what the slide's script drew, then the slide's own CSS. A text that
 * clears its threshold, or an element that no longer crosses an edge, once a layer is gone is
 * that layer's to fix. With both gone, a text that still fails is the theme's, and an element that
 * still overflows is its content's: too much for the theme's sizes. A text that shows no glyph
 * once a layer is gone is no longer measured as the audience sees it: one the slide's CSS alone
 * shows is marked so, and one the draw alone shows is no layer's unless it still fails with both
 * gone. The page is not put back.
 */
async function attributeFindings(
  page: Page,
  pending: { failing: Failing[]; crossing: Crossing[] },
): Promise<void> {
  let { failing, crossing } = pending;
  // Texts that showed no glyph the last time they were measured.
  const unseen = new Set<Failing>();
  for (const layer of LAYERS) {
    if (failing.length === 0 && crossing.length === 0) {
      return;
    }
    if (!(await page.evaluate(layer.strip, SLIDE_CSS_ID))) {
      continue;
    }
    // Transitions and animations the change sets off would otherwise be caught midway.
    await page.evaluate(finishBeat);
    const measured = await page.evaluate(measureSlideInPage);
    crossing = crossing.filter(({ finding, element, frame }) => {
      const now = measured.elements[element];
      const still =
        now !== undefined &&
        (finding.clip === undefined ? crossesEdge(frame, now) : findClippedText([now]).length > 0);
      if (now && !still) {
        finding.origin = layer.origin;
        return false;
      }
      return true;
    });
    if (failing.length === 0) {
      continue;
    }
    const texts = await pageTexts(page, measured);
    const contrasts = await textContrasts(page, texts);
    const now = new Map(texts.map((text, at) => [text.key, { text, contrast: contrasts[at] }]));
    failing = failing.filter((entry) => {
      const measuredText = now.get(entry.key);
      const seen = !unseen.has(entry);
      if (!measuredText?.contrast) {
        if (layer.origin === "slide" && seen) {
          entry.finding.onlyWithSlideCss = true;
          return false;
        }
        unseen.add(entry);
        return true;
      }
      if (measuredText.contrast.ratio >= contrastThreshold(measuredText.text)) {
        // Hidden with the layer before gone, it may owe its low contrast to that layer as well.
        if (seen) {
          entry.finding.origin = layer.origin;
        }
        return false;
      }
      unseen.delete(entry);
      return true;
    });
  }
  for (const entry of failing) {
    if (!unseen.has(entry)) {
      entry.finding.origin = "theme";
    }
  }
  for (const { finding } of crossing) {
    finding.origin = "content";
  }
}

/**
 * What a slide adds over the theme, outermost first, each with how to take it away in the page;
 * `strip` says whether there was anything to take.
 */
const LAYERS: Array<{
  origin: Exclude<ContrastOrigin, "theme"> & OverflowOrigin;
  strip: (slideCssId: string) => boolean;
}> = [
  {
    origin: "script",
    strip: () => {
      const undo = window.__dekUndoDraw;
      undo?.();
      return undo !== undefined;
    },
  },
  {
    origin: "slide",
    strip: (id) => {
      const style = document.getElementById(id);
      style?.remove();
      return style !== null;
    },
  },
];
