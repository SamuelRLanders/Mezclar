import "./GroupDetails.css";

export type GroupMember = { player_id: string; name: string };

interface GroupDetailsProps {
  groupIndex: number;
  members: GroupMember[];
  roster?: GroupMember[];
}

export default function GroupDetails({ groupIndex, members, roster }: GroupDetailsProps) {
  const currentMembers = roster
    ? roster.filter((player) => members.some((member) => member.player_id === player.player_id))
    : members;

  return (
    <section className="group-details" aria-label={`Group ${groupIndex + 1}`}>
      <h2>Group {groupIndex + 1}</h2>
      <p>{currentMembers.map((member) => member.name).join(", ")}</p>
    </section>
  );
}
