import { useMemo, useRef, useState } from "react";
import { PAPER_SIZE_NAMES, STANDARD_SCALES, paperSpec, planFromTemplate, planLayoutFromModel, scaleLabel } from "@sketchor/core";
import { bus, doc, useApp } from "../state/store";
import { setActiveLayout } from "./layoutState";
import { installTemplatePack, loadContributedTemplates } from "./templateStore";
import { t } from "../i18n";
import { coreText } from "../i18n/coreText";

/**
 * L-08: "Layout from model". Pick the paper, whether to add a border + title block, a scale (or fit) and what to
 * frame (the whole drawing or the selection); one click creates the layout with its viewport (one undo step) and
 * switches to it. `fromTemplate` starts on the first installed sheet template. The plan is recomputed live so the dialog can say which scale "fit" gave and whether it fits.
 */
export function LayoutWizard({ onClose, fromTemplate = false }: { onClose: () => void; fromTemplate?: boolean }) {
  const selection = useApp((s) => s.selection);
  const [size, setSize] = useState("A4");
  const [orientation, setOrientation] = useState<"landscape" | "portrait">("landscape");
  const [titleBlock, setTitleBlock] = useState(true);
  const [scale, setScale] = useState("fit");
  const [useSelection, setUseSelection] = useState(selection.length > 0);
  const [name, setName] = useState("");
  // L-09: sheet templates contributed by plugins; "" = a plain sheet built from the options below.
  const [packVersion, setPackVersion] = useState(0);
  const templates = useMemo(() => loadContributedTemplates(), [packVersion]);
  const [templateIdx, setTemplateIdx] = useState(fromTemplate && templates.length > 0 ? "0" : "");
  const [note, setNote] = useState(fromTemplate && templates.length === 0 ? t("layouts.noTemplates") : "");
  const fileRef = useRef<HTMLInputElement>(null);
  const template = templateIdx === "" ? undefined : templates[Number(templateIdx)];
  const installPack = async (f: File) => {
    const r = installTemplatePack(await f.text());
    if (r.ok) {
      setPackVersion((v) => v + 1);
      if (fromTemplate && templateIdx === "") setTemplateIdx("0");
      setNote(t("layouts.installed", { count: r.count, id: r.id, warnings: r.warnings.length ? t("common.warningsTail", { count: r.warnings.length }) : "" }));
    } else setNote(r.reason);
  };

  const options = useMemo(
    () => ({
      ...(name.trim() ? { name } : {}),
      paper: paperSpec(size, orientation),
      titleBlock,
      scale,
      ...(useSelection && selection.length > 0 ? { ids: selection } : {}),
    }),
    [name, size, orientation, titleBlock, scale, useSelection, selection],
  );
  const plan = useMemo(() => {
    if (template) {
      const made = planFromTemplate(doc, template, { ...(name.trim() ? { name } : {}), ...(useSelection && selection.length > 0 ? { ids: selection } : {}) });
      return made ? { layoutName: made.layoutNames[0], commands: made.commands, scale: 0, fits: true, warnings: made.warnings } : null;
    }
    return planLayoutFromModel(doc, options);
  }, [options, template, name, useSelection, selection]);

  const create = () => {
    if (!plan) return;
    bus.execute(plan.commands[0]);
    setActiveLayout(plan.layoutName);
    onClose();
  };

  return (
    <div className="fill-panel" data-testid="layout-wizard" style={{ minWidth: 340, top: "20%", position: "fixed" }}>
      <strong>{fromTemplate ? t("layouts.wizardTemplate") : t("layouts.wizardModel")}</strong>
      <div className="fill-row">
        <label>
          {t("common.name")}{" "}
          <input value={name} placeholder="Layout1" style={{ width: 120 }} data-testid="wizard-name" onChange={(e) => setName(e.target.value)} />
        </label>
      </div>
      <div className="fill-row">
        <label>
          {t("layouts.template")}{" "}
          <select value={templateIdx} data-testid="wizard-template" onChange={(e) => setTemplateIdx(e.target.value)}>
            <option value="">{t("layouts.plainSheet")}</option>
            {templates.map((tpl, i) => (
              <option key={`${tpl.file}:${i}`} value={i}>{tpl.title}</option>
            ))}
          </select>
        </label>
        <button className="btn ghost sm" data-testid="wizard-install-template" onClick={() => fileRef.current?.click()}>
          {t("common.installPack")}
        </button>
        <input ref={fileRef} type="file" accept=".json,application/json" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void installPack(f); }} />
      </div>
      {note && <div className="fill-row" style={{ opacity: 0.8 }}>{note}</div>}
      <div className="fill-row" hidden={!!template}>
        <label>
          {t("layouts.paper")}{" "}
          <select value={size} data-testid="wizard-paper" onChange={(e) => setSize(e.target.value)}>
            {PAPER_SIZE_NAMES.filter((n) => n !== "Custom").map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
        </label>
        <select value={orientation} data-testid="wizard-orientation" onChange={(e) => setOrientation(e.target.value as "landscape" | "portrait")}>
          <option value="landscape">{t("layouts.landscape")}</option>
          <option value="portrait">{t("layouts.portrait")}</option>
        </select>
      </div>
      <div className="fill-row" hidden={!!template}>
        <label>
          {t("common.scale")}{" "}
          <select value={scale} data-testid="wizard-scale" onChange={(e) => setScale(e.target.value)}>
            <option value="fit">{t("layouts.fit")}</option>
            {STANDARD_SCALES.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </label>
        <label>
          <input type="checkbox" checked={titleBlock} data-testid="wizard-titleblock" onChange={(e) => setTitleBlock(e.target.checked)} />{" "}{t("layouts.titleBlock")}
        </label>
      </div>
      {selection.length > 0 && (
        <div className="fill-row">
          <label>
            <input type="checkbox" checked={useSelection} data-testid="wizard-selection" onChange={(e) => setUseSelection(e.target.checked)} />{" "}{t("layouts.frameSelection")}
          </label>
        </div>
      )}
      <div className="fill-row" data-testid="wizard-summary" style={{ opacity: 0.8 }}>
        {template
          ? plan
            ? t("layouts.templateSummary", { title: template.title, count: template.layouts.length })
            : t("layouts.templateEmpty")
          : plan
            ? t("layouts.viewportAt", { scale: scaleLabel(plan.scale), note: plan.fits ? "" : t("layouts.notFit") })
            : t("layouts.nothingToFrame")}
      </div>
      {plan?.warnings.map((w) => (
        <div key={w} className="fill-row" style={{ opacity: 0.8 }}>
          {coreText(w)}
        </div>
      ))}
      <div className="fill-row">
        <button className="btn" data-testid="wizard-create" disabled={!plan} onClick={create}>
          {t("layouts.create")}
        </button>
        <button className="btn ghost" onClick={onClose}>
          {t("common.cancel")}
        </button>
      </div>
    </div>
  );
}
