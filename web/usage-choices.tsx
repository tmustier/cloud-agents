import { SegmentedControl } from "@earendil-works/elanor-react";

export function Choices({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: ReadonlyArray<{ value: string; label: string }>;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <SegmentedControl.Root
      aria-label={label}
      value={[value]}
      onValueChange={([next]) => {
        if (next !== undefined) {
          onChange(next);
        }
      }}
    >
      {options.map((option) => (
        <SegmentedControl.Item key={option.value} value={option.value}>
          {option.label}
        </SegmentedControl.Item>
      ))}
    </SegmentedControl.Root>
  );
}
