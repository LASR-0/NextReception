import type {
  SiteDepartment,
  SiteDepartmentList,
  SitePeople,
} from "@nextreception/contract";
import { Text, ToggleSwitch } from "@primer/react";
import { DataTable, Table } from "@primer/react/experimental";
import { useEffect, useState } from "react";
import {
  type ApiResult,
  type SendResult,
  fetchSiteDepartments,
  fetchSitePeople,
  setDepartmentHidden,
} from "./api.js";
import { managersHere } from "./button-editor.js";
import { departmentState, onKioskText } from "./department-view.js";
import { type KioskOutlet, useKioskSetup } from "./KioskSetupPage.js";
import { DEPARTMENT_UNREACHABLE } from "./warnings-view.js";
import { Empty, Loading, ProblemWith } from "./states.js";
import styles from "./KioskSetup.module.css";

// Kiosk setup's departments (brief 5, H1; D84, D86): HRT's departments in
// their tree, each with its managers based at the site, who are told when a
// visitor picks it; whether it's on the kiosk, and why not. Hiding one and
// showing it again saves to the setup, like the rest of Kiosk setup; who
// manages a department is HRT's, so it's changed there.

export function KioskDepartmentsPage() {
  const outlet = useKioskSetup();
  // Discard changes the setup under the page: start again from it.
  return <Departments key={outlet.version} outlet={outlet} />;
}

type Failed = Exclude<SendResult<unknown>, { state: "ok" }>;

function Departments({ outlet }: { outlet: KioskOutlet }) {
  const { site, refreshSite, saving, warnings } = outlet;
  // Departments on the kiosk whose managers here can't be told now, as
  // published (I1).
  const unreachable = new Set(
    (warnings?.departments ?? [])
      .filter((w) => w.siteId === site.id)
      .map((w) => w.departmentId),
  );
  const [list, setList] = useState<ApiResult<SiteDepartmentList> | null>(null);
  const [people, setPeople] = useState<ApiResult<SitePeople> | null>(null);
  // The department being changed.
  const [changing, setChanging] = useState<number | null>(null);
  const [failed, setFailed] = useState<Failed | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const aborted = () => {
      // Aborted: the page closed.
    };
    fetchSiteDepartments(site.id, controller.signal).then(setList, aborted);
    fetchSitePeople(site.id, controller.signal).then(setPeople, aborted);
    return () => {
      controller.abort();
    };
  }, [site.id]);

  async function setHidden(department: SiteDepartment, hidden: boolean) {
    setChanging(department.id);
    setFailed(null);
    saving(true);
    try {
      const result = await setDepartmentHidden(site.id, department.id, hidden);
      if (result.state !== "ok") {
        setFailed(result);
        return;
      }
      setList((current) =>
        current?.state === "ok"
          ? {
              state: "ok",
              data: {
                departments: current.data.departments.map((d) =>
                  d.id === result.data.id ? result.data : d,
                ),
              },
            }
          : current,
      );
      refreshSite();
    } finally {
      saving(false);
      setChanging(null);
    }
  }

  const intro = (
    <p className={styles.muted}>
      Visitors who pick a department are told through its managers in HRT based
      at {site.displayName}. Who manages a department is changed in HRT.
    </p>
  );
  if (list === null || people === null) {
    return (
      <div className={styles.form}>
        {intro}
        <Loading what="the departments" />
      </div>
    );
  }
  if (list.state !== "ok" || people.state !== "ok") {
    return (
      <div className={styles.form}>
        {intro}
        <ProblemWith result={list.state !== "ok" ? list : people} />
      </div>
    );
  }
  const { departments } = list.data;
  const here = people.data.people;

  return (
    <div className={styles.form}>
      {intro}
      {failed !== null && <ProblemWith result={failed} />}
      {departments.length === 0 ? (
        <Empty
          title="No departments yet"
          description="Departments come from HRT, and show here after a sync."
        />
      ) : (
        <Table.Container>
          <Table.Title as="h3" id="departments-shown">
            {onKioskText(departments)}
          </Table.Title>
          <DataTable
            aria-labelledby="departments-shown"
            data={departments}
            columns={[
              {
                id: "name",
                header: "Department",
                rowHeader: true,
                width: "growCollapse",
                renderCell: (department) => (
                  <span
                    id={`department-${String(department.id)}`}
                    className={styles.departmentName}
                    style={{
                      paddingInlineStart: `calc(${String(department.depth)} * var(--base-size-20))`,
                    }}
                  >
                    {department.name}
                  </span>
                ),
              },
              {
                id: "managers",
                header: "Managers here",
                width: "growCollapse",
                renderCell: (department) => (
                  <Managers
                    department={department}
                    here={here}
                    unreachable={unreachable.has(department.id)}
                  />
                ),
              },
              {
                id: "kiosk",
                header: "On the kiosk",
                width: "growCollapse",
                renderCell: (department) => {
                  const state = departmentState(department);
                  return (
                    <div className={styles.kioskCell}>
                      <ToggleSwitch
                        size="small"
                        aria-labelledby={`department-${String(department.id)}`}
                        aria-describedby={
                          state.reason === null
                            ? undefined
                            : `department-${String(department.id)}-why`
                        }
                        checked={state.onKiosk}
                        disabled={!state.canShow || changing !== null}
                        loading={changing === department.id}
                        statusLabelPosition="end"
                        onClick={() => {
                          void setHidden(department, state.onKiosk);
                        }}
                      />
                      {state.reason !== null && (
                        <Text
                          id={`department-${String(department.id)}-why`}
                          className={
                            state.canShow ? styles.muted : styles.attention
                          }
                        >
                          {state.reason}
                        </Text>
                      )}
                    </div>
                  );
                },
              },
            ]}
          />
        </Table.Container>
      )}
      <p className={styles.muted}>
        Saved changes go to the iPads when you publish.
      </p>
    </div>
  );
}

// Its active managers based here, who are told; and any elsewhere, who
// aren't.
function Managers({
  department,
  here,
  unreachable,
}: {
  department: SiteDepartment;
  here: SitePeople["people"];
  // None of them can be told now (I1).
  unreachable: boolean;
}) {
  const told = managersHere(department, here);
  const ids = new Set(here.map((person) => person.id));
  const elsewhere = department.managers.filter(
    (manager) => manager.isActive && !ids.has(manager.id),
  );
  return (
    <div className={styles.buttonText}>
      {told.length === 0 ? (
        <Text className={styles.muted}>None here</Text>
      ) : (
        <span>{told.join(", ")}</span>
      )}
      {elsewhere.length > 0 && (
        <Text className={styles.muted}>
          Elsewhere:{" "}
          {elsewhere
            .map((manager) => `${manager.name} (${manager.locationName})`)
            .join(", ")}
        </Text>
      )}
      {unreachable && (
        <Text className={styles.attention}>{DEPARTMENT_UNREACHABLE}</Text>
      )}
    </div>
  );
}
