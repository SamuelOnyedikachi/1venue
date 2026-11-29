const data = require('./data');

module.exports = {
  id: 'projects',
  register(ctx) {
    const { broadcast } = ctx;

    ctx.onWs('project-share', async ({ msg, participantId, meeting, meetingCode }) => {
      const actor = meeting.participants.get(participantId);
      if (!actor || (actor.role !== 'host' && actor.role !== 'cohost' && !actor.isHost)) return;
      const projectId = Number(msg.projectId || msg.id);
      if (!projectId) return;
      const project = await data.getBySlugOrId(projectId);
      if (!project) return;
      const member = actor.userId ? await data.membership(project.id, actor.userId) : null;
      if (!data.canRead(project, member, {})) return;
      const mode = msg.mode === 'editable' ? 'editable' : 'readonly';
      const row = await data.shareInMeeting({
        code: meetingCode,
        historyId: meeting.historyId || null,
        projectId: project.id,
        mode,
        sharedBy: actor.userId || null,
      });
      const share = {
        id: Number(row.id),
        projectId: Number(project.id),
        slug: project.slug,
        title: project.title,
        mode,
        sharedBy: actor.userId || null,
        sharedByName: actor.name || '',
      };
      meeting.projectShare = share;
      broadcast(meetingCode, { type: 'project-share', share });
    });

    ctx.onWs('project-share-end', async ({ participantId, meeting, meetingCode }) => {
      const actor = meeting.participants.get(participantId);
      if (!actor || (actor.role !== 'host' && actor.role !== 'cohost' && !actor.isHost)) return;
      await data.endShare(meetingCode);
      meeting.projectShare = null;
      broadcast(meetingCode, { type: 'project-share-end' });
    });
  },
};
