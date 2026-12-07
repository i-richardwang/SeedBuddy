export function PreviewThumb({ src, alt }: { src: string; alt: string }) {
  return (
    <span className="ui-preview-thumb">
      <img alt={alt} decoding="async" loading="lazy" src={src} />
    </span>
  );
}
