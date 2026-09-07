import { supabase } from "@/integrations/supabase/client";

export type DocumentAction =
  | "document_uploaded"
  | "document_sent"
  | "document_upload_failed"
  | "document_upload_retried"
  | "document_updated"
  | "document_deleted";

/** Writes an audit trail row for a document action. Never throws. */
export const logDocumentEvent = async (params: {
  action: DocumentAction;
  clientId: string;
  clientName?: string | null;
  title: string;
  details?: Record<string, any>;
}) => {
  try {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return;
    const { data: profile } = await supabase
      .from("profiles")
      .select("display_name")
      .eq("user_id", user.id)
      .maybeSingle();
    await supabase.from("audit_log").insert({
      actor_id: user.id,
      actor_name: profile?.display_name || user.email || "Unknown",
      target_id: params.clientId,
      target_name: params.clientName || null,
      action: params.action,
      entity_type: "document",
      details: {
        document_title: params.title,
        at: new Date().toISOString(),
        ...(params.details || {}),
      } as any,
    } as any);
  } catch {
    /* audit failures must never block the user */
  }
};

/** Notifies the client's portal account that a document is ready for them. */
export const notifyClientDocument = async (params: {
  clientId: string;
  title: string;
  message?: string;
}) => {
  try {
    const { data: client } = await supabase
      .from("clients")
      .select("user_id")
      .eq("id", params.clientId)
      .maybeSingle();
    if (!client?.user_id) return;
    await supabase.from("notifications").insert({
      user_id: client.user_id,
      title: "New document available",
      message: params.message || `“${params.title}” is now available in your portal.`,
      type: "document",
      link: "/client-portal",
    } as any);
  } catch {
    /* notification failures must never block the user */
  }
};
