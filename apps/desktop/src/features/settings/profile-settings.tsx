import { Autocomplete } from "@base-ui/react/autocomplete";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Upload } from "lucide-react";
import { type FormEvent, useId, useRef, useState } from "react";
import { Avatar } from "../../components/avatar";
import { api, apiRequest } from "../../lib/api";
import { authClient } from "../../lib/auth-client";
import type { AuthUser } from "../auth/use-session";
import type { OrgInfo } from "../orgs/use-org";
import { settingsAction, settingsPrimary } from "./settings-styles";

export const settingsInput =
  "w-full min-w-0 rounded-lg border border-(--field-border) bg-white px-3 py-2 text-sm";

interface Profile {
  image: string | null;
  name: string;
  timezone: string | null;
}

const timezones = ["UTC", ...(Intl.supportedValuesOf?.("timeZone") ?? [])];
const formats = ["image/jpeg", "image/png", "image/webp"];
const maxImageBytes = 10 * 1024 * 1024;

export async function uploadProfileImage(path: string, file: File) {
  if (file.size > maxImageBytes) {
    throw new Error("Choose an image under 10 MB.");
  }
  if (file.type && !formats.includes(file.type)) {
    throw new Error("Choose a JPEG, PNG, or WebP image.");
  }
  return apiRequest<{ image: string }>(path, {
    method: "PUT",
    headers: { "Content-Type": file.type || "application/octet-stream" },
    body: await file.arrayBuffer(),
  });
}

export function ImageSettings({
  email,
  image,
  label,
  name,
  path,
  saved,
}: {
  email?: string;
  image?: string | null;
  label: string;
  name: string;
  path: string;
  saved: (image: string | null) => Promise<void> | void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const uploadLabel = image ? "Change image" : "Upload image";
  const [feedback, setFeedback] = useState("");
  const [error, setError] = useState("");
  const mutation = useMutation({
    mutationFn: (file: File | null): Promise<{ image: string | null }> => {
      if (!file) {
        return api.delete<{ image: null }>(path);
      }
      return uploadProfileImage(path, file);
    },
    onMutate: () => {
      setFeedback("");
      setError("");
    },
    onSuccess: async (result) => {
      await saved(result.image);
      setFeedback(result.image ? "Image updated." : "Image removed.");
    },
    onError: (failure) => setError(failure.message),
  });

  return (
    <div className="settings-identity">
      <div className="flex flex-wrap items-center gap-4">
        <Avatar
          className="size-16 shrink-0 bg-(--workspace-strong) text-base text-white"
          image={image}
          name={name}
          size={64}
        />
        <div className="min-w-0 flex-1">
          <h2 className="break-words font-semibold text-lg">{name}</h2>
          {email && (
            <p className="settings-muted break-all text-[13px]">{email}</p>
          )}
        </div>
        <div className="settings-image-actions">
          <p className="settings-muted mb-2 text-xs">
            JPEG, PNG, or WebP · up to 10 MB and 32 MP
          </p>
          <div className="flex flex-wrap @min-[430px]:justify-end gap-2">
            <input
              accept={formats.join(",")}
              aria-label={label}
              className="hidden"
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                if (file) {
                  mutation.mutate(file);
                }
              }}
              ref={input}
              type="file"
            />
            <button
              className={`${settingsAction} gap-1.5`}
              disabled={mutation.isPending}
              onClick={() => input.current?.click()}
              type="button"
            >
              <Upload aria-hidden size={13} />
              {mutation.isPending ? "Updating…" : uploadLabel}
            </button>
            {image && (
              <button
                className={settingsAction}
                disabled={mutation.isPending}
                onClick={() => mutation.mutate(null)}
                type="button"
              >
                Remove image
              </button>
            )}
          </div>
        </div>
      </div>
      {feedback && (
        <p className="settings-muted mt-2 text-xs" role="status">
          {feedback}
        </p>
      )}
      {error && (
        <p className="mt-2 text-red-800 text-xs" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

function DetailsForm({
  current,
  save,
  workspace = false,
}: {
  current: { name: string; timezone?: string | null };
  save: (details: { name: string; timezone: string | null }) => Promise<void>;
  workspace?: boolean;
}) {
  const timezoneId = useId();
  const [name, setName] = useState(current.name);
  const [timezone, setTimezone] = useState(current.timezone ?? "");
  const [saved, setSaved] = useState(false);
  const mutation = useMutation({
    mutationFn: save,
    onSuccess: () => setSaved(true),
  });
  const changed =
    current.name !== name.trim() ||
    (current.timezone ?? "") !== timezone.trim();

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (name.trim() && changed) {
      mutation.mutate({ name: name.trim(), timezone: timezone.trim() || null });
    }
  }

  return (
    <form className="mb-2" onSubmit={submit}>
      <label className="settings-field">
        {workspace ? "Workspace name" : "Display name"}
        <input
          autoComplete={workspace ? "organization" : "name"}
          className={settingsInput}
          disabled={mutation.isPending}
          maxLength={100}
          onChange={(event) => {
            setName(event.currentTarget.value);
            setSaved(false);
          }}
          required
          value={name}
        />
      </label>
      {!workspace && (
        <label className="settings-field" htmlFor={timezoneId}>
          Dashboard time zone
          <Autocomplete.Root
            disabled={mutation.isPending}
            items={timezones}
            onValueChange={(value) => {
              setTimezone(value);
              setSaved(false);
            }}
            openOnInputClick
            value={timezone}
          >
            <Autocomplete.Input
              className={settingsInput}
              id={timezoneId}
              maxLength={100}
              placeholder="Use device time zone"
            />
            <Autocomplete.Portal>
              <Autocomplete.Positioner
                align="start"
                className="larity-dropdown-positioner"
                sideOffset={5}
              >
                <Autocomplete.Popup className="larity-dropdown-popup">
                  <Autocomplete.Empty className="larity-dropdown-group-label">
                    No matching time zones
                  </Autocomplete.Empty>
                  <Autocomplete.List className="larity-dropdown-list">
                    {(zone: string) => (
                      <Autocomplete.Item
                        className="larity-dropdown-option"
                        key={zone}
                        value={zone}
                      >
                        {zone}
                      </Autocomplete.Item>
                    )}
                  </Autocomplete.List>
                </Autocomplete.Popup>
              </Autocomplete.Positioner>
            </Autocomplete.Portal>
          </Autocomplete.Root>
        </label>
      )}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {(changed || mutation.isPending) && (
          <>
            <button
              className={settingsAction}
              disabled={mutation.isPending}
              onClick={() => {
                setName(current.name);
                setTimezone(current.timezone ?? "");
                setSaved(false);
                mutation.reset();
              }}
              type="button"
            >
              Cancel
            </button>
            <button
              className={settingsPrimary}
              disabled={mutation.isPending || !name.trim()}
              type="submit"
            >
              {mutation.isPending ? "Saving…" : "Save changes"}
            </button>
          </>
        )}
        {saved && (
          <span className="settings-muted text-xs" role="status">
            Changes saved.
          </span>
        )}
      </div>
      {mutation.error && (
        <p className="text-red-800 text-xs" role="alert">
          {mutation.error.message}
        </p>
      )}
    </form>
  );
}

export function AccountSettings({
  user,
  signOut,
  refreshSession,
  orgName,
}: {
  user: AuthUser;
  signOut: () => Promise<void>;
  refreshSession: () => Promise<unknown>;
  orgName: string;
}) {
  const queryClient = useQueryClient();
  const accountKey = ["account", user.id];
  const profile = useQuery({
    queryKey: accountKey,
    queryFn: () => api.get<Profile>("/account"),
  });
  const otherSessions = useMutation({
    mutationFn: async () => {
      const result = await authClient.revokeOtherSessions();
      if (result.error) {
        throw new Error(
          result.error.message ?? "Could not sign out other devices."
        );
      }
    },
  });
  return (
    <>
      {profile.data && (
        <>
          <ImageSettings
            email={user.email}
            image={profile.data.image}
            label="Profile photo"
            name={profile.data.name}
            path="/account/image"
            saved={async (image) => {
              queryClient.setQueryData<Profile>(
                accountKey,
                (previous) => previous && { ...previous, image }
              );
              await refreshSession();
            }}
          />
          <DetailsForm
            current={profile.data}
            save={async (details) => {
              queryClient.setQueryData(
                accountKey,
                await api.patch<Profile>("/account", details)
              );
              await refreshSession();
            }}
          />
        </>
      )}
      {profile.isError && (
        <button
          className={settingsAction}
          onClick={() => profile.refetch()}
          type="button"
        >
          Retry loading profile
        </button>
      )}
      {profile.isPending && (
        <p className="settings-muted text-sm" role="status">
          Loading profile…
        </p>
      )}
      {!profile.data && (
        <div className="settings-row">
          <h3>Email address</h3>
          <p className="break-all">{user.email}</p>
        </div>
      )}
      <div className="settings-row">
        <h3>Current workspace</h3>
        <p className="break-words">{orgName}</p>
      </div>
      <h2 className="settings-section-title">Sessions</h2>
      <div className="settings-row">
        <h3>This device</h3>
        <button className={settingsAction} onClick={signOut} type="button">
          Sign out
        </button>
      </div>
      <div className="settings-row">
        <h3>Other devices</h3>
        <button
          className={settingsAction}
          disabled={otherSessions.isPending}
          onClick={() => otherSessions.mutate()}
          type="button"
        >
          Sign out other devices
        </button>
        {otherSessions.isSuccess && (
          <p className="w-full" role="status">
            Other sessions signed out.
          </p>
        )}
        {otherSessions.error && (
          <p className="w-full" role="alert">
            {otherSessions.error.message}
          </p>
        )}
      </div>
    </>
  );
}

export function WorkspaceSettings({
  workspace,
  canManage,
}: {
  workspace: OrgInfo;
  canManage: boolean;
}) {
  const queryClient = useQueryClient();
  const key = ["org", workspace.id];
  const path = `/workspace/${workspace.id}`;
  return canManage ? (
    <>
      <ImageSettings
        image={workspace.image}
        label="Workspace image"
        name={workspace.name}
        path={`${path}/image`}
        saved={(image) => {
          queryClient.setQueryData<OrgInfo>(
            key,
            (previous) => previous && { ...previous, image }
          );
        }}
      />
      <DetailsForm
        current={workspace}
        save={async ({ name }) => {
          const changed = await api.patch<OrgInfo>(path, { name });
          queryClient.setQueryData<OrgInfo>(key, (previous) => ({
            ...previous,
            ...changed,
          }));
        }}
        workspace
      />
    </>
  ) : (
    <div className="flex items-center gap-3">
      <Avatar
        className="size-10"
        image={workspace.image}
        name={workspace.name}
      />
      <p className="font-semibold text-sm">{workspace.name}</p>
    </div>
  );
}
