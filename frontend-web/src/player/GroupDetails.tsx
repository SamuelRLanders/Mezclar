import "./GroupDetails.css";

type GroupMember = { player_id: string; name: string };

interface GroupDetailsProps {
  groupIndex: number;
  members: GroupMember[];
}

export default function GroupDetails({ groupIndex, members }: GroupDetailsProps) {
  return (
    <section className="group-details" aria-label={`Group ${groupIndex + 1}`}>
      <h2>Group {groupIndex + 1}</h2>
      <p>{members.map((member) => member.name).join(", ")}</p>
    </section>
  );
}
