import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { GroupRow, Table, Td, Th } from "./Table";

describe("Table", () => {
  it("renders headers, a group row spanning all columns and cells", () => {
    render(
      <Table head={<><Th>Topic</Th><Th>Leader</Th></>}>
        <GroupRow cols={2}>orders</GroupRow>
        <tr><Td>0</Td><Td>1</Td></tr>
      </Table>,
    );
    expect(screen.getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Topic", "Leader"]);
    expect(screen.getByText("orders").closest("td")).toHaveAttribute("colspan", "2");
    expect(screen.getAllByRole("cell")).toHaveLength(3);
  });
});
