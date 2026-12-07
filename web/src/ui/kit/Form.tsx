import { Collapsible } from "@base-ui/react/collapsible";
import { Field } from "@base-ui/react/field";
import { Fieldset } from "@base-ui/react/fieldset";
import { Form as BaseForm } from "@base-ui/react/form";
import { ChevronRight } from "lucide-react";
import {
  cloneElement,
  isValidElement,
  type ReactNode,
  useId,
  useState,
} from "react";

import { cn } from "./cn";
import { Icon } from "./Icon";

interface FormProps extends Omit<BaseForm.Props, "className"> {
  className?: string;
}

function FormRoot({ className, ...rest }: FormProps) {
  return <BaseForm className={cn("ui-form", className)} {...rest} />;
}

// Phrasing content only so FormTitle is valid inside <label>.
function FormTitle({ title, desc }: { desc?: ReactNode; title: ReactNode }) {
  return (
    <span className="ui-form-title">
      <span className="ui-form-title-title">{title}</span>
      {desc && <small className="ui-form-title-desc">{desc}</small>}
    </span>
  );
}

export interface FormFieldProps extends Omit<
  Field.Root.Props,
  "render" | "children" | "className"
> {
  children?: ReactNode;
  className?: string;
  desc?: ReactNode;
  /** Renders Fieldset.Root + Legend instead of a single-control Field.Label. */
  fieldset?: boolean;
  /** Helper text displayed below the control, keeping multi-column control rows aligned. */
  hint?: ReactNode;
  label: ReactNode;
  labelHidden?: boolean;
  layout?: "horizontal" | "vertical";
  /** Adds a required marker and forwards required to non-fieldset child controls. */
  required?: boolean;
}

function FormField({
  children,
  className,
  desc,
  fieldset,
  hint,
  label,
  labelHidden,
  layout = "vertical",
  required,
  ...rest
}: FormFieldProps) {
  const FieldLabel = fieldset ? Fieldset.Legend : Field.Label;

  const control =
    required &&
    !fieldset &&
    isValidElement<{ required?: boolean }>(children) &&
    children.props.required === undefined
      ? cloneElement(children, { required: true })
      : children;

  return (
    <Field.Root
      className={cn(
        "ui-form-field",
        layout === "vertical"
          ? "ui-form-field-vertical"
          : "ui-form-field-horizontal",
        className,
      )}
      render={fieldset ? <Fieldset.Root /> : undefined}
      {...rest}
    >
      <FieldLabel
        className={cn("ui-form-field-label", labelHidden && "sr-only")}
      >
        <FormTitle
          desc={desc}
          title={
            required ? (
              <span>
                <span aria-hidden className="ui-form-field-required">
                  *
                </span>
                {label}
              </span>
            ) : (
              label
            )
          }
        />
      </FieldLabel>
      <div
        className={cn(
          "ui-form-field-control",
          layout === "vertical" && "ui-form-field-control-vertical",
        )}
      >
        {control}
        {hint != null ? (
          <Field.Description className="ui-form-field-hint">
            {hint}
          </Field.Description>
        ) : null}
        <Field.Error className="ui-form-field-error" />
      </div>
    </Field.Root>
  );
}

interface FormGroupProps {
  children: ReactNode;
  collapsible?: boolean;
  /** Initial open state when collapsible; defaults to false. */
  defaultOpen?: boolean;
  description?: ReactNode;
  /** Shown in the heading; hidden while a collapsible group is closed. */
  extra?: ReactNode;
  title: ReactNode;
}

function FormGroup({
  children,
  collapsible,
  defaultOpen = false,
  description,
  extra,
  title,
}: FormGroupProps) {
  const titleId = useId();
  const descriptionId = useId();
  const [open, setOpen] = useState(defaultOpen);
  const shown = !collapsible || open;

  const naming = {
    "aria-describedby":
      description != null && shown ? descriptionId : undefined,
    "aria-labelledby": titleId,
  };
  const name = <span id={titleId}>{title}</span>;
  const command =
    extra != null && shown ? (
      <span className="ui-form-group-extra">{extra}</span>
    ) : null;
  const content = (
    <>
      {description != null ? (
        <p className="ui-form-group-description" id={descriptionId}>
          {description}
        </p>
      ) : null}
      <div className="ui-form-group-body">{children}</div>
    </>
  );

  if (!collapsible) {
    return (
      <fieldset {...naming} className="ui-form-group">
        <legend className="ui-form-group-title">
          <span className="ui-form-group-heading">
            {name}
            {command}
          </span>
        </legend>
        {content}
      </fieldset>
    );
  }

  return (
    <Collapsible.Root
      {...naming}
      className="ui-form-group ui-form-group-collapsible"
      open={open}
      onOpenChange={setOpen}
      render={<fieldset />}
    >
      <legend className="ui-form-group-title">
        <span className="ui-form-group-heading">
          <Collapsible.Trigger className="ui-form-group-trigger">
            {name}
            <Icon
              aria-hidden
              className="ui-form-group-indicator"
              icon={ChevronRight}
              size={16}
            />
          </Collapsible.Trigger>
          {command}
        </span>
      </legend>
      <Collapsible.Panel className="ui-form-group-panel">
        <div className="ui-form-group-panel-content">{content}</div>
      </Collapsible.Panel>
    </Collapsible.Root>
  );
}

export const Form = Object.assign(FormRoot, {
  Field: FormField,
  Group: FormGroup,
});
