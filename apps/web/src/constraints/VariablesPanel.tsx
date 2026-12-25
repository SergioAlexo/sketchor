import { useMemo, useState } from "react";
import type { DimensionEntity } from "@sketchor/core";
import { activateConfiguration, captureConfiguration, configurations, matchesConfiguration, evaluateValue, paramEnv, PARAMS_TABLE, renameParamError, resolveParams, validateParam } from "@sketchor/core";
import { bus, doc, useApp } from "../state/store";
import { t } from "../i18n";
import { coreText } from "../i18n/coreText";

/**
 * The Variables panel (T-45): named parameters (`width = 100`, `half = width/2`)
 * that driving dimensions can reference. Values are mm / radians; a unit
 * suffix (`2in`, `30deg`) converts. Every edit is a `put-param` /
 * `delete-param` command, so changing a variable re-drives the sketch in one
 * undo step. The selected dimension gets an expression field below.
 */
function ParamRow({ name, expression, comment }: { name: string; expression: string; comment?: string }) {
  const [text, setText] = useState(expression);
  const [error, setError] = useState<string | null>(null);
  const [newName, setNewName] = useState(name);
  const [nameError, setNameError] = useState<string | null>(null);
  const resolved = resolveParams(doc.records(PARAMS_TABLE)).get(name);
  /** T-46: everything that reads the variable follows the new name, in one undo step. */
  const rename = () => {
    const to = newName.trim();
    const err = to === name ? null : renameParamError(doc, name, to);
    setNameError(err);
    if (!err && to !== name) bus.execute({ type: "rename-table-record", table: PARAMS_TABLE, from: name, to });
  };
  const commit = () => {
    if (text === expression) return;
    const err = validateParam(doc.records(PARAMS_TABLE), name, text);
    setError(err);
    if (!err) bus.execute({ type: "put-param", name, expression: text, ...(comment ? { comment } : {}) });
  };
  return (
    <div className="variable-row" data-testid={`variable-${name}`}>
      <input
        className="propspanel-input variable-name"
        value={newName}
        spellCheck={false}
        data-testid={`variable-rename-${name}`}
        onChange={(e) => setNewName(e.target.value)}
        onBlur={rename}
        onKeyDown={(e) => {
          if (e.key === "Enter") rename();
          else if (e.key === "Escape") {
            setNewName(name);
            setNameError(null);
          }
        }}
        title={nameError ? coreText(nameError) : t("variables.renameTitle")}
        aria-invalid={!!nameError}
      />
      <input
        className="propspanel-input"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === "Enter" && commit()}
        title={error || resolved?.error ? coreText(error ?? resolved!.error!) : (comment ?? "")}
        aria-invalid={!!(error ?? resolved?.error)}
      />
      <span className="variable-value">{resolved?.value !== undefined ? String(Math.round(resolved.value * 1e6) / 1e6) : "!"}</span>
      <button className="btn ghost sm" title={t("variables.delete")} onClick={() => bus.execute({ type: "delete-param", name })}>
        ✕
      </button>
    </div>
  );
}

function DimensionExpression({ dim }: { dim: DimensionEntity }) {
  const [text, setText] = useState(dim.expression ?? "");
  const [error, setError] = useState<string | null>(null);
  const angular = dim.kind === "angular2l" || dim.kind === "angular3p";
  const commit = () => {
    if (text === (dim.expression ?? "")) return;
    if (text.trim() === "") {
      const { expression: _drop, ...rest } = dim;
      void _drop;
      bus.execute({ type: "update-entity", entity: rest });
      return;
    }
    const r = evaluateValue(text, paramEnv(doc.records(PARAMS_TABLE)), angular ? "angle" : "length");
    if (!r.ok) return setError(r.error);
    setError(null);
    bus.execute({ type: "update-entity", entity: { ...dim, expression: text, value: r.value } });
  };
  return (
    <div className="variable-row" data-testid="dim-expression">
      <span className="variable-name">{t("variables.value")}</span>
      <input
        className="propspanel-input"
        placeholder={angular ? t("variables.exampleAngle") : t("variables.exampleLength")}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === "Enter" && commit()}
        title={coreText(error ?? "")}
        aria-invalid={!!error}
      />
      {error && <span className="variable-value">{coreText(error)}</span>}
    </div>
  );
}

/** SK-12: named rows of the values above; picking one re-drives the sketch in one undo step. */
function Configurations() {
  useApp((s) => s.revision);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const rows = configurations(doc);
  const save = (rowName: string) => {
    const commands = captureConfiguration(doc, rowName);
    if (commands.length) bus.execute({ type: "batch", commands });
    setName("");
  };
  const use = (rowName: string) => {
    const r = activateConfiguration(doc, rowName);
    setError("error" in r ? r.error : null);
    if ("commands" in r && r.commands.length) bus.execute({ type: "batch", commands: r.commands });
  };
  return (
    <>
      <div className="constraint-listhead">
        <span>{t("variables.configurations")}</span>
      </div>
      {rows.map((row) => (
        <div className="variable-row" key={row.name} data-testid={`configuration-${row.name}`}>
          <span className="variable-name" title={Object.entries(row.values).map(([k, v]) => `${k} = ${v}`).join("\n")}>
            {matchesConfiguration(doc, row.name) ? "● " : ""}
            {row.name}
          </span>
          <button className="btn ghost sm" data-testid="configuration-use" onClick={() => use(row.name)}>
            {t("variables.use")}
          </button>
          <button className="btn ghost sm" title={t("variables.updateTitle")} onClick={() => save(row.name)}>
            {t("variables.update")}
          </button>
          <button className="btn ghost sm" title={t("variables.deleteConfiguration")} onClick={() => bus.execute({ type: "delete-table-record", table: "configurations", name: row.name })}>
            ✕
          </button>
        </div>
      ))}
      <div className="variable-row">
        <input className="propspanel-input" placeholder={t("variables.configurationName")} value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && save(name)} data-testid="configuration-name" />
        <button className="btn sm" onClick={() => save(name)} data-testid="configuration-save">
          {t("variables.saveCurrent")}
        </button>
      </div>
      {error && <div className="constraint-listhead">{coreText(error)}</div>}
    </>
  );
}

export function VariablesPanel({ onClose }: { onClose: () => void }) {
  const revision = useApp((s) => s.revision);
  const selection = useApp((s) => s.selection);
  const [name, setName] = useState("");
  const [expr, setExpr] = useState("");
  const [error, setError] = useState<string | null>(null);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const records = useMemo(() => doc.records(PARAMS_TABLE), [revision]);
  const dim = useMemo(() => {
    const e = selection.length === 1 ? doc.get(selection[0]!) : undefined;
    return e?.type === "dimension" ? e : null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selection, revision]);

  const add = () => {
    const err = validateParam(records, name, expr);
    setError(err);
    if (err) return;
    bus.execute({ type: "put-param", name, expression: expr });
    setName("");
    setExpr("");
  };

  return (
    <aside className="propspanel" data-testid="variables-panel">
      <div className="layerpanel-header">
        <span>{t("variables.heading")}</span>
        <button className="btn ghost sm" onClick={onClose} title={t("common.close")}>
          ✕
        </button>
      </div>
      <div className="constraint-listhead">
        <span>{t("variables.defined", { count: records.length })}</span>
      </div>
      {records.map((r) => (
        <ParamRow key={`${r.name}:${String(r.expression)}`} name={r.name} expression={String(r.expression ?? "")} comment={typeof r.comment === "string" ? r.comment : undefined} />
      ))}
      <div className="variable-row">
        <input className="propspanel-input" placeholder={t("variables.name")} value={name} onChange={(e) => setName(e.target.value)} data-testid="variable-new-name" />
        <input
          className="propspanel-input"
          placeholder={t("variables.expression")}
          value={expr}
          onChange={(e) => setExpr(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && add()}
          data-testid="variable-new-expr"
        />
        <button className="btn sm" onClick={add} data-testid="variable-add">
          {t("common.add")}
        </button>
      </div>
      {error && <div className="constraint-listhead">{coreText(error)}</div>}
      {records.length > 0 && <Configurations />}
      {dim && (
        <>
          <div className="constraint-listhead">
            <span>{t("variables.selectedDimension")}</span>
          </div>
          <DimensionExpression key={`${dim.id}:${dim.expression ?? ""}`} dim={dim} />
        </>
      )}
    </aside>
  );
}
