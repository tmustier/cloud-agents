import { VisibleImage } from "./pictures.tsx";
import { DownloadIcon } from "@earendil-works/elanor-icons-react/download";
import type { MarkdownComponents, MarkdownLinkProps } from "@earendil-works/elanor-markdown/react";
import { FastMarkdown } from "./fast-markdown.tsx";
import { Button, CopyButton, Prose } from "@earendil-works/elanor-react";
import { lazy, memo, Suspense, useMemo, useState } from "react";
import { AGENT_PATH } from "./agent-ids.ts";
import { answerComponents } from "./agent-mentions.tsx";
import { fileUrl, livePageUrl } from "./api.ts";
import { Loading } from "./cloud.tsx";
import { samePlaces } from "./code-layout.ts";
import { CodeLines } from "./code-lines.tsx";
import { CommentDock, FileAbout, useComments, useKeptInSight } from "./file-comments.tsx";
import type { FileComments, FilePlace, Surface } from "./file-comments.tsx";
import { kindText, linesAt, sizeText } from "./file-text.ts";
import type { FileLook, SheetLook } from "./file-text.ts";
import { isIPhoneOrIPad } from "./home-screen.tsx";
import { back, useReadFor } from "./hooks.ts";
import { FilesIcon, ShareIcon } from "./icons.tsx";
import { LivePage } from "./live-page.tsx";
import { Notice } from "./notice.tsx";
import { openedLast, openFile } from "./open-file.ts";
import type { OpenedFile } from "./open-file.ts";
import { PanelHead } from "./panel.tsx";
import { Recording } from "./recording.tsx";
import { fetchFile, useSaving } from "./save-file.ts";
import type { Saving } from "./save-file.ts";
import { locationIn, placeIn, rangeOf, rangesOf } from "./text-place.ts";

const PdfView = lazy(() => import("./pdf-view.tsx").then((m) => ({ default: m.PdfView })));

type TextFile = Extract<OpenedFile, { kind: "text" }>;

const BLOCKS = "[data-line], tr, p, li, h1, h2, h3, h4, h5, h6, blockquote, pre";

export function FileView({
  agent,
  id,
  shared,
  comments,
}: {
  agent: string;
  id: string;
  shared: string | undefined;
  comments: FileComments | undefined;
}) {
  const { value: file, problem } = useReadFor(id, (signal) => openFile(id, shared, signal), {
    stored: () => openedLast(id),
    immutable: true,
  });
  const saving = useSaving(async () => {
    if (file?.kind === "text" && file.isExcerpt) {
      return new File([file.text ?? ""], shortName(file.name), { type: "text/plain" });
    }
    return fetchFile(fileUrl(id, shared), file?.name ?? "File");
  });
  const name = file === undefined ? "File" : shortName(file.name);
  return (
    <section className="file-page" aria-label={name}>
      <PanelHead title={name} onBack={() => back(`/a/${agent}`)}>
        {file?.kind === "text" && !file.isCut && file.text !== undefined && (
          <CopyButton value={file.text} aria-label="Copy all" hierarchy="tertiary" />
        )}
        {file !== undefined && (
          <button
            type="button"
            className="icon"
            aria-label={isIPhoneOrIPad ? "Share or save" : "Download"}
            title={isIPhoneOrIPad ? "Share or save" : "Download"}
            disabled={saving.state === "reads"}
            onClick={saving.save}
          >
            {isIPhoneOrIPad ? <ShareIcon /> : <DownloadIcon />}
          </button>
        )}
      </PanelHead>
      <Notice
        problem={
          saving.problem ??
          (file === undefined ? problem : undefined) ??
          (saving.state === "ready"
            ? { text: "The file is ready. Press Share again.", signedOut: false, isHint: true }
            : undefined)
        }
      />
      {file === undefined ? (
        problem === undefined && <Reading />
      ) : file.kind === "text" ? (
        <TextView key={id} id={id} file={file} comments={comments} />
      ) : file.kind === "pdf" ? (
        <Suspense fallback={<Reading />}>
          <PdfView
            key={id}
            id={id}
            file={file}
            shared={shared}
            comments={comments}
            otherwise={(why) => (
              <div className="scroll">
                <Elsewhere file={file} saving={saving} why={why} />
              </div>
            )}
          />
        </Suspense>
      ) : (
        <div className="scroll">
          <Drawn id={id} file={file} shared={shared} saving={saving} />
        </div>
      )}
    </section>
  );
}

const Reading = () => (
  <div className="pad">
    <Loading what="file" />
  </div>
);

const shortName = (path: string): string => path.split("/").at(-1) ?? path;

function Drawn({
  id,
  file,
  shared,
  saving,
}: {
  id: string;
  file: Exclude<OpenedFile, { kind: "text" | "pdf" }>;
  shared: string | undefined;
  saving: Saving;
}) {
  const src = fileUrl(id, shared);
  switch (file.kind) {
    case "picture":
      return <VisibleImage className="file-picture" src={src} alt={file.name} />;
    case "recording":
      return (
        <div className="pad">
          <Recording src={src} label={file.name} size={undefined} />
        </div>
      );
    case "sound":
      return (
        <div className="pad">
          <audio className="file-sound" src={src} controls aria-label={file.name} />
        </div>
      );
    case "page":
      return <LivePage id={id} src={livePageUrl(id, shared)} name={file.name} />;
    case "other":
      return <Elsewhere file={file} saving={saving} why={file.why} />;
  }
}

function Elsewhere({
  file,
  saving,
  why,
}: {
  file: OpenedFile;
  saving: Saving;
  why?: string | undefined;
}) {
  return (
    <div className="file-other">
      <FilesIcon />
      <p className="name">{file.name}</p>
      <p className="quiet">
        {[kindText(file.name), sizeText(file.size)].filter(Boolean).join(" · ")}
      </p>
      {why !== undefined && <p className="quiet">{why}</p>}
      <Button disabled={saving.state === "reads"} onClick={saving.save}>
        {saving.state === "reads" ? "Downloading…" : isIPhoneOrIPad ? "Open or save…" : "Download"}
      </Button>
    </div>
  );
}

const PRESSED: Record<FileLook["kind"], string> = {
  markdown: "a paragraph",
  document: "a paragraph",
  prose: "a paragraph",
  table: "a row",
  sheets: "a row",
  lines: "a line",
};

function TextView({
  id,
  file,
  comments,
}: {
  id: string;
  file: TextFile;
  comments: FileComments | undefined;
}) {
  const [body, setBody] = useState<HTMLDivElement | null>(null);
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  const [isOriginal, setOriginal] = useState(false);
  const { look } = file;
  const canFormat = look.kind === "lines" && look.shown !== look.text;
  const shown = look.kind !== "lines" ? undefined : isOriginal ? look.text : look.shown;
  const surface = useMemo(() => surfaceOf(file, body, shown), [file, body, shown]);
  const state = useComments(id, surface, comments);
  useKeptInSight(scroller, surface, state.writing?.place);
  const isEmpty = file.text === "";
  return (
    <>
      <div ref={setScroller} className="scroll">
        <FileAbout
          file={file}
          pressed={comments === undefined || isEmpty ? undefined : PRESSED[look.kind]}
        >
          {canFormat && " "}
          {canFormat && (
            <button type="button" className="link" onClick={() => setOriginal(!isOriginal)}>
              {isOriginal ? "Show formatted" : "Show original"}
            </button>
          )}
        </FileAbout>
        {isEmpty && <p className="quiet file-about">This file is empty.</p>}
        <div
          ref={setBody}
          className="file-text"
          data-look={look.kind}
          data-asks={comments === undefined ? undefined : ""}
          onClick={state.press}
        >
          {look.kind === "lines" ? (
            <CodeLines
              name={file.name}
              written={look.text}
              shown={shown ?? look.text}
              first={file.first}
            />
          ) : (
            <Look look={look} />
          )}
        </div>
        {file.isCut && (
          <p className="quiet file-about">
            {file.isExcerpt
              ? "This is the excerpt the agent showed."
              : "Only the beginning is shown. Save the file to read the rest."}
          </p>
        )}
      </div>
      <CommentDock {...state} />
    </>
  );
}

function surfaceOf(file: TextFile, body: HTMLElement | null, shown: string | undefined): Surface {
  const { look } = file;
  const places =
    look.kind === "lines" && shown !== undefined && shown !== look.text
      ? samePlaces(look.text, shown)
      : undefined;
  const inPage = (place: FilePlace) => places?.toOther(place) ?? place;
  const inFile = (range: Range) => {
    const place = body === null ? undefined : placeIn(body, range);
    return place && (places?.toOne(place) ?? place);
  };
  const ranges = (place: FilePlace) => (body === null ? [] : rangesOf(body, inPage(place)));
  return {
    isProse: look.kind !== "lines",
    select: inFile,
    press: (target) => {
      const block = target.closest<HTMLElement>(BLOCKS);
      if (body === null || block === null || !body.contains(block)) {
        return undefined;
      }
      const place = inFile(whole(block));
      return place && { place, said: block.innerText.trim() };
    },
    ranges,
    rect: (place) =>
      body === null ? undefined : rangeOf(body, inPage(place))?.getBoundingClientRect(),
    about: (place, said) =>
      body === null ? { code: said, on: `\`${file.name}\`` } : aboutPlace(file, body, place, said),
  };
}

function whole(element: Element): Range {
  const range = document.createRange();
  range.selectNodeContents(element);
  return range;
}

function aboutPlace(
  { name, look, first }: TextFile,
  body: Element,
  place: FilePlace,
  said: string,
) {
  if (look.kind === "lines") {
    const { from, to } = linesAt(look.text, place, first);
    const start = look.text.lastIndexOf("\n", place.start - 1) + 1;
    const isFromStart = look.text.slice(start, place.start).trim() === "";
    const lines = from === to ? `line ${from}` : `lines ${from}–${to}`;
    return {
      code: look.text.slice(isFromStart ? start : place.start, place.end),
      on: `\`${name}\` ${lines}`,
    };
  }
  return { code: said, on: `\`${name}\`${locationIn(body, place)}` };
}

const AnswerLink = answerComponents.link;

function Link(props: MarkdownLinkProps) {
  const { target, children } = props;
  const leadsNowhere = target.kind === "local" && !AGENT_PATH.test(target.raw);
  return leadsNowhere || AnswerLink === undefined ? (
    <span title={target.kind === "local" ? target.raw : undefined}>{children}</span>
  ) : (
    <AnswerLink {...props} />
  );
}

const COMPONENTS: Partial<MarkdownComponents> = { ...answerComponents, link: Link };

const Look = memo(function Look({ look }: { look: Exclude<FileLook, { kind: "lines" }> }) {
  if (look.kind === "markdown") {
    return (
      <div className="answer" data-text-context="prose">
        <FastMarkdown
          text={look.text}
          writing={false}
          mode="file"
          fallbackComponents={COMPONENTS}
        />
      </div>
    );
  }
  if (look.kind === "prose") {
    return look.text.split(/\n{2,}/).map((words, index) => <p key={index}>{words}</p>);
  }
  if (look.kind === "document") {
    return <Document html={look.html} />;
  }
  if (look.kind === "sheets") {
    return look.sheets.map((sheet, index) => <Sheet key={index} sheet={sheet} />);
  }
  const [head = [], ...rows] = look.rows;
  return (
    <div className="file-table">
      <table>
        <thead>
          <tr>
            {head.map((cell, index) => (
              <th key={index}>{cell}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={index}>
              {row.map((cell, at) => (
                <td key={at}>{cell}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
});

function Document({ html }: { html: string }) {
  return (
    <div className="answer">
      <Prose className="file-document" dangerouslySetInnerHTML={{ __html: html }} />
    </div>
  );
}

function Sheet({ sheet: { name, columns, rows, isCut } }: { sheet: SheetLook }) {
  return (
    <section>
      <h2>{name}</h2>
      {rows.length === 0 ? (
        <p className="quiet file-about">This sheet is empty.</p>
      ) : (
        <div className="file-table">
          <table>
            <thead aria-hidden="true">
              <tr data-letters={""}>
                {columns.map((letters) => (
                  <th key={letters} data-letters={letters} />
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map(({ number, cells }) => (
                <tr key={number} data-row={number}>
                  {columns.map((letters, at) => (
                    <td key={letters} data-number={cells[at]?.isNumber === true ? "" : undefined}>
                      {cells[at]?.text}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {isCut && (
        <p className="quiet file-about">
          Only the beginning is shown. Save the file to see the rest.
        </p>
      )}
    </section>
  );
}
