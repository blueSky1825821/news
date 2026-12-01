export default function XinwenlianboHeadlines({ headlines, className }) {
  return (
    <ol className={className}>
      {headlines.map(({ title, subitems }, index) => (
        <li key={index}>
          {title}
          {subitems.length > 0 && (
            <ol className="mb-1 list-none pl-5">
              {subitems.map((item, position) => <li key={position}>（{position + 1}）{item}</li>)}
            </ol>
          )}
        </li>
      ))}
    </ol>
  );
}
