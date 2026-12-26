// The list of post types under "Publicar en X". It is shared by the incident popup (PostButtons in
// FeaturePopup.tsx) and by the sidebar's blank posts (BlankPostTile in Sidebar.tsx), which decide what
// publishing does and receive the chosen post and picture through `onPublish`.
import { useState, type ReactElement, type Ref } from "react";
import { pictureUrl, type PostPicture, type PostValues, type XPreset } from "../social/xPost";

interface PostMenuListProps {
  presets: XPreset[];
  // The values of the hover preview of each post's text.
  previewValues: PostValues;
  // Placed before the preview text, to say when the preview is only an example.
  previewPrefix?: string;
  className?: string;
  listReference: Ref<HTMLDivElement>;
  onPublish: (preset: XPreset, imageFile: string) => void;
}

// A post with a single picture is published on click. A post with several pictures opens their miniatures
// under its name instead, and clicking a miniature publishes the post with that picture.
export function PostMenuList({ presets, previewValues, previewPrefix = "", className = "", listReference, onPublish }: PostMenuListProps): ReactElement {
  // The label of the post whose miniatures are showing, if any.
  const [expandedLabel, setExpandedLabel] = useState<string | null>(null);
  return (
    <div className={`post-menu-list ${className}`} role="menu" ref={listReference}>
      {presets.map((preset: XPreset) => {
        const isExpanded: boolean = expandedLabel === preset.label;
        return (
          <div key={preset.label} className="post-menu-entry">
            <button
              className="post-menu-item"
              role="menuitem"
              aria-expanded={preset.pictures ? isExpanded : undefined}
              onClick={() => (preset.pictures ? setExpandedLabel(isExpanded ? null : preset.label) : onPublish(preset, preset.imageFile))}
              title={previewPrefix + preset.buildText(previewValues)}
            >
              {preset.label}
            </button>
            {preset.pictures && isExpanded && (
              <div className="post-pictures">
                {preset.pictures.map((picture: PostPicture) => (
                  <button key={picture.imageFile} className="post-picture" onClick={() => onPublish(preset, picture.imageFile)} title={picture.name} aria-label={`Publicar con la imagen ${picture.name}`}>
                    <img src={pictureUrl(picture.imageFile)} alt="" onLoad={(loadEvent) => loadEvent.currentTarget.scrollIntoView({ block: "nearest" })} />
                  </button>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
