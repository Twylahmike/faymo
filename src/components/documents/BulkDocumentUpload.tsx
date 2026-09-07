import { useMemo, useRef, useState } from "react";
import JSZip from "jszip";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { FileArchive, Upload, CheckCircle2, AlertCircle, Loader2, X, RotateCcw } from "lucide-react";
import { DOC_TYPES, defaultContent, getDocType } from "@/lib/documentTypes";
import { uploadDocumentFile } from "@/lib/documentFiles";
import { logDocumentEvent, notifyClientDocument } from "@/lib/documentEvents";

const MAX_MB = 20;
const ALLOWED = ["pdf", "doc", "docx", "txt", "rtf", "csv", "xls", "xlsx", "ppt", "pptx", "png", "jpg", "jpeg", "webp", "gif", "heic"];

type FileState = "ready" | "uploading" | "done" | "failed";

interface Candidate {
  id: string;
  name: string;
  source: string; // zip name or "Selected files"
  size: number;
  file: File;
  docType: string;
  matched: boolean;
  state: FileState;
  progress: number;
  error?: string;
}

interface Rejected {
  name: string;
  reason: string;
}

const guessType = (name: string): string | null => {
  const n = name.toLowerCase();
  const rules: [string, string][] = [
    ["inquiry", "inquiry_form"],
    ["enquiry", "inquiry_form"],
    ["agreement", "agreement"],
    ["contract", "agreement"],
    ["invoice", "invoice"],
    ["welcome email", "welcome_email"],
    ["welcome-email", "welcome_email"],
    ["welcome", "welcome_document"],
    ["questionnaire", "questionnaire"],
    ["proposal", "proposal"],
    ["strategy", "strategy_kpi"],
    ["kpi", "strategy_kpi"],
    ["calendar", "content_calendar"],
    ["notes", "content_creation_notes"],
    ["analytics", "monthly_analytics"],
    ["report", "monthly_analytics"],
    ["feedback", "feedback_form"],
    ["portal", "client_portal_summary"],
  ];
  for (const [needle, type] of rules) if (n.includes(needle)) return type;
  return null;
};

const ext = (name: string) => name.split(".").pop()?.toLowerCase() || "";
const safe = (name: string) => name.replace(/[^a-zA-Z0-9._-]/g, "_");

const validate = (name: string, size: number): string | null => {
  if (!name || name.startsWith(".") || name.includes("__MACOSX")) return "Hidden or system file";
  if (size === 0) return "File is empty";
  if (size > MAX_MB * 1024 * 1024) return `Larger than ${MAX_MB}MB`;
  if (!ALLOWED.includes(ext(name))) return `Unsupported file type (.${ext(name) || "unknown"})`;
  return null;
};

const BulkDocumentUpload = ({
  clientId,
  clientName,
  open,
  onOpenChange,
  onDone,
}: {
  clientId: string;
  clientName?: string;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onDone: () => void;
}) => {
  const [reading, setReading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [rejected, setRejected] = useState<Rejected[]>([]);
  const [finished, setFinished] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const reset = () => {
    setCandidates([]);
    setRejected([]);
    setFinished(false);
    if (inputRef.current) inputRef.current.value = "";
  };

  const patch = (id: string, changes: Partial<Candidate>) =>
    setCandidates((prev) => prev.map((c) => (c.id === id ? { ...c, ...changes } : c)));

  const addFiles = async (fileList: FileList) => {
    setReading(true);
    setFinished(false);
    const nextCandidates: Candidate[] = [];
    const nextRejected: Rejected[] = [];

    const push = (name: string, file: File, source: string) => {
      const reason = validate(name, file.size);
      if (reason) return nextRejected.push({ name, reason });
      const guessed = guessType(name);
      nextCandidates.push({
        id: `${name}-${nextCandidates.length}-${Date.now()}`,
        name,
        source,
        size: file.size,
        file,
        docType: guessed || "file_attachment",
        matched: !!guessed,
        state: "ready",
        progress: 0,
      });
    };

    for (const file of Array.from(fileList)) {
      if (ext(file.name) === "zip") {
        try {
          const zip = await JSZip.loadAsync(file);
          const entries = Object.values(zip.files).filter((e) => !e.dir);
          if (entries.length === 0) nextRejected.push({ name: file.name, reason: "ZIP contains no files" });
          for (const entry of entries) {
            const base = entry.name.split("/").pop() || entry.name;
            if (entry.name.includes("__MACOSX") || base.startsWith(".")) {
              nextRejected.push({ name: entry.name, reason: "Hidden or system file" });
              continue;
            }
            const blob = await entry.async("blob");
            push(base, new File([blob], base, { type: blob.type }), file.name);
          }
        } catch {
          nextRejected.push({ name: file.name, reason: "ZIP could not be opened — it may be corrupted or password-protected" });
        }
      } else {
        push(file.name, file, "Selected files");
      }
    }

    // duplicate names within the batch
    const seen = new Set<string>();
    const deduped = nextCandidates.filter((c) => {
      if (seen.has(c.name.toLowerCase())) {
        nextRejected.push({ name: c.name, reason: "Duplicate file name in this batch" });
        return false;
      }
      seen.add(c.name.toLowerCase());
      return true;
    });

    setCandidates((prev) => [...prev, ...deduped]);
    setRejected((prev) => [...prev, ...nextRejected]);
    setReading(false);
    if (deduped.length === 0 && nextRejected.length > 0) toast.error("No usable files found in that selection");
  };

  const setType = (id: string, docType: string) => patch(id, { docType, matched: true });
  const removeCandidate = (id: string) => setCandidates((prev) => prev.filter((c) => c.id !== id));

  // Preview grouped by the document type each file maps to
  const grouped = useMemo(() => {
    const map = new Map<string, Candidate[]>();
    for (const c of candidates) {
      const list = map.get(c.docType) || [];
      list.push(c);
      map.set(c.docType, list);
    }
    return Array.from(map.entries());
  }, [candidates]);

  const uploadOne = async (c: Candidate, userId: string | null, isRetry: boolean) => {
    patch(c.id, { state: "uploading", progress: 15, error: undefined });
    const { path, error: upErr } = await uploadDocumentFile(clientId, c.file);
    if (upErr || !path) {
      patch(c.id, { state: "failed", progress: 0, error: `Upload failed — ${upErr}` });
      await logDocumentEvent({
        action: "document_upload_failed", clientId, clientName, title: c.name,
        details: { reason: upErr, stage: "storage", retry: isRetry },
      });
      return false;
    }
    patch(c.id, { progress: 70 });
    const def = getDocType(c.docType);
    const { error } = await supabase.from("documents").insert({
      client_id: clientId,
      doc_type: c.docType as any,
      title: c.name,
      content: (def ? defaultContent(def) : {}) as any,
      status: "sent",
      file_url: path,
      file_name: c.name,
      client_fillable: !!def?.clientFillable,
      created_by: userId,
    } as any);
    if (error) {
      patch(c.id, { state: "failed", progress: 0, error: `Could not save — ${error.message}` });
      await logDocumentEvent({
        action: "document_upload_failed", clientId, clientName, title: c.name,
        details: { reason: error.message, stage: "save", retry: isRetry },
      });
      return false;
    }
    patch(c.id, { state: "done", progress: 100 });
    await logDocumentEvent({
      action: isRetry ? "document_upload_retried" : "document_uploaded",
      clientId, clientName, title: c.name,
      details: { doc_type: c.docType, source: c.source, bulk: true },
    });
    return true;
  };

  const runUpload = async (list: Candidate[], isRetry = false) => {
    if (!list.length) return;
    setSaving(true);
    const { data: { user } } = await supabase.auth.getUser();
    let ok = 0;
    for (const c of list) {
      const success = await uploadOne(c, user?.id ?? null, isRetry);
      if (success) ok++;
    }
    setSaving(false);
    setFinished(true);
    if (ok) {
      toast.success(`${ok} document${ok === 1 ? "" : "s"} added`);
      await notifyClientDocument({
        clientId,
        title: `${ok} new document${ok === 1 ? "" : "s"}`,
        message: `${ok} new document${ok === 1 ? " is" : "s are"} available in your portal.`,
      });
    }
    onDone();
  };


  const pending = candidates.filter((c) => c.state === "ready");
  const failed = candidates.filter((c) => c.state === "failed");
  const done = candidates.filter((c) => c.state === "done");
  const overall = candidates.length
    ? Math.round(candidates.reduce((s, c) => s + c.progress, 0) / candidates.length)
    : 0;

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) reset(); onOpenChange(o); }}>
      <DialogContent className="sm:max-w-2xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="font-display">Bulk upload documents</DialogTitle>
        </DialogHeader>

        <input
          ref={inputRef}
          type="file"
          multiple
          className="hidden"
          accept=".zip,.pdf,.doc,.docx,.txt,.rtf,.csv,.xls,.xlsx,.ppt,.pptx,image/*"
          onChange={(e) => e.target.files?.length && addFiles(e.target.files)}
        />

        <button
          onClick={() => inputRef.current?.click()}
          disabled={reading || saving}
          className="w-full border-2 border-dashed border-border rounded-lg p-6 text-center hover:border-primary/50 hover:bg-accent/30 transition-colors disabled:opacity-50"
        >
          {reading ? <Loader2 className="h-7 w-7 mx-auto text-primary animate-spin" /> : <FileArchive className="h-7 w-7 mx-auto text-muted-foreground mb-2" />}
          <p className="text-sm">{reading ? "Reading files..." : "Choose a ZIP or several files"}</p>
          <p className="text-xs text-muted-foreground mt-1">Each file is matched to a document type automatically. Max {MAX_MB}MB per file.</p>
        </button>

        {candidates.length > 0 && (
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <Label>{candidates.length} file{candidates.length === 1 ? "" : "s"} · mapping preview</Label>
              <span className="text-xs text-muted-foreground">{done.length} done · {failed.length} failed · {pending.length} waiting</span>
            </div>
            {(saving || finished) && <Progress value={overall} className="h-1.5" />}

            {grouped.map(([type, files]) => (
              <div key={type} className="rounded-lg border border-border">
                <div className="flex items-center justify-between px-3 py-2 bg-secondary/50 rounded-t-lg">
                  <p className="text-sm font-medium">{getDocType(type)?.label || "Uploaded File"}</p>
                  <Badge variant="secondary">{files.length}</Badge>
                </div>
                <div className="divide-y divide-border">
                  {files.map((c) => (
                    <div key={c.id} className="flex flex-wrap items-center gap-2 p-2">
                      <div className="min-w-0 flex-1">
                        <p className="text-sm truncate flex items-center gap-1">
                          {c.state === "done" && <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500 shrink-0" />}
                          {c.state === "failed" && <AlertCircle className="h-3.5 w-3.5 text-red-500 shrink-0" />}
                          {c.state === "uploading" && <Loader2 className="h-3.5 w-3.5 text-primary animate-spin shrink-0" />}
                          {c.name}
                        </p>
                        <p className="text-xs text-muted-foreground truncate">
                          {(c.size / 1024 / 1024).toFixed(2)} MB · from {c.source} ·{" "}
                          {c.matched ? "matched automatically" : "no match — choose a type"}
                        </p>
                        {c.state !== "ready" && <Progress value={c.progress} className="h-1 mt-1" />}
                        {c.error && <p className="text-xs text-red-500 break-all mt-1">{c.error}</p>}
                      </div>
                      <Select value={c.docType} onValueChange={(v) => setType(c.id, v)} disabled={saving || c.state === "done"}>
                        <SelectTrigger className="h-8 w-44 bg-secondary border-border text-xs"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          {DOC_TYPES.map((d) => <SelectItem key={d.type} value={d.type}>{d.label}</SelectItem>)}
                        </SelectContent>
                      </Select>
                      {c.state !== "done" && (
                        <Button variant="ghost" size="icon" className="h-8 w-8" disabled={saving} onClick={() => removeCandidate(c.id)}>
                          <X className="h-4 w-4" />
                        </Button>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}

        {rejected.length > 0 && (
          <div className="rounded-lg border border-red-500/40 bg-red-500/10 p-3 space-y-1">
            <p className="text-sm font-medium text-red-500 flex items-center gap-1">
              <AlertCircle className="h-4 w-4" /> {rejected.length} file{rejected.length === 1 ? "" : "s"} skipped
            </p>
            {rejected.map((r, i) => (
              <p key={i} className="text-xs text-red-500/90 break-all">{r.name} — {r.reason}</p>
            ))}
          </div>
        )}

        {finished && (
          <div className="rounded-lg border border-border p-3 space-y-1">
            <div className="flex flex-wrap gap-2">
              <Badge className="bg-emerald-500/15 text-emerald-500">{done.length} uploaded</Badge>
              <Badge className="bg-red-500/15 text-red-500">{failed.length} failed</Badge>
              <Badge variant="secondary">{rejected.length} skipped</Badge>
            </div>
            {failed.length > 0 && (
              <p className="text-xs text-muted-foreground pt-1">Use “Retry failed” to try the failed files again.</p>
            )}
          </div>
        )}

        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={() => { reset(); onOpenChange(false); }}>Close</Button>
          {failed.length > 0 && (
            <Button variant="outline" disabled={saving} onClick={() => runUpload(failed, true)}>
              <RotateCcw className="h-4 w-4 mr-1" /> Retry failed ({failed.length})
            </Button>
          )}
          <Button
            onClick={() => runUpload(pending)}
            disabled={saving || reading || pending.length === 0}
            className="rounded-full bg-primary text-primary-foreground"
          >
            <Upload className="h-4 w-4 mr-1" /> {saving ? "Uploading..." : `Upload ${pending.length || ""}`.trim()}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

export default BulkDocumentUpload;
