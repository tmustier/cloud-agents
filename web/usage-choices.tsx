import { SegmentedControl } from "@earendil-works/elanor-react";

export function Choices<Value extends string>({
  label,
  disabled = false,
  options,
  value,
  onChange,
}: {
  label: string;
  disabled?: boolean;
  options: ReadonlyArray<{ value: Value; label: string }>;
  value: Value;
  onChange: (value: Value) => void;
}) {
  return (
    <SegmentedControl.Root
      className="switches"
      aria-label={label}
      disabled={disabled}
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
