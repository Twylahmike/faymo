import { supabase } from "@/integrations/supabase/client";

export const DOC_BUCKET = "client-documents";

const safe = (name: string) => name.replace(/[^a-zA-Z0-9._-]/g, "_");

/** Uploads a document file into the private bucket. Returns the storage path. */
export const uploadDocumentFile = async (
  clientId: string,
  file: File,
  folder: "documents" | "uploads" = "documents",
): Promise<{ path: string | null; error: string | null }> => {
  const path = `clients/${clientId}/${folder}/${Date.now()}-${safe(file.name)}`;
  const { error } = await supabase.storage.from(DOC_BUCKET).upload(path, file);
  if (error) return { path: null, error: error.message };
  return { path, error: null };
};

/**
 * Resolves a stored file reference to something openable.
 * Legacy rows hold a full public URL; new rows hold a private storage path
 * that only the owning client or agency staff can sign for.
 */
export const resolveDocumentUrl = async (fileRef: string): Promise<string | null> => {
  if (/^https?:\/\//i.test(fileRef)) return fileRef;
  const { data, error } = await supabase.storage.from(DOC_BUCKET).createSignedUrl(fileRef, 60 * 10);
  if (error) return null;
  return data.signedUrl;
};

/** Opens a document file in a new tab, signing the URL first when it is private. */
export const openDocumentFile = async (fileRef: string): Promise<boolean> => {
  const url = await resolveDocumentUrl(fileRef);
  if (!url) return false;
  window.open(url, "_blank", "noopener,noreferrer");
  return true;
};
