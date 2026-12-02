const data = require('./data');

module.exports = {
  id: 'projects',
  register(ctx) {
    const { broadcast } = ctx;
    const isMod = (a) => !!a && (a.role === 'host' || a.role === 'cohost' || !!a.isHost);
    // Present / stop: hosts, or whoever is presenting the project right now.
    const mayControl = (a, meeting) => isMod(a) || (!!a && a.userId && meeting.projectShare && Number(meeting.projectShare.sharedBy) === Number(a.userId));

    ctx.onWs('project-share', async ({ msg, participantId, meeting, meetingCode }) => {
      const actor = meeting.participants.get(participantId);
      if (!actor) return;
      if (!isMod(actor) && !require('../../lib/permissions').can(meeting, actor, 'screenShare')) return;
      if (!isMod(actor) && meeting.projectShare && Number(meeting.projectShare.sharedBy) !== Number(actor.userId)) return;
      const projectId = Number(msg.projectId || msg.id);
      if (!projectId) return;
      const project = await data.getBySlugOrId(projectId);
      if (!project) return;
      const member = actor.userId ? await data.membership(project.id, actor.userId) : null;
      // Public projects, or private ones this person owns or edits.
      if (!(project.visibility === 'public' || data.canEdit(member))) return;
      const mode = msg.mode === 'editable' && data.canEdit(member) ? 'editable' : 'readonly';
      const files = require('./files');
      const file = await files.pickPresentationFile(project.id, msg.fileId || msg.file);
      const row = await data.shareInMeeting({
        code: meetingCode,
        historyId: meeting.historyId || null,
        projectId: project.id,
        mode,
        sharedBy: actor.userId || null,
        fileId: file && file.id,
        presentIndex: msg.presentIndex,
      });
      const share = {
        id: Number(row.id),
        projectId: Number(project.id),
        slug: project.slug,
        title: project.title,
        mode: row.mode,
        sharedBy: actor.userId || null,
        sharedByName: actor.name || '',
        fileId: file && file.id,
        fileKind: file && file.kind,
        fileTitle: file && file.title,
        presentIndex: Number(row.present_index) || 0,
      };
      meeting.projectShare = share;
      broadcast(meetingCode, { type: 'project-share', share });
    });

    ctx.onWs('project-share-present', async ({ msg, participantId, meeting, meetingCode }) => {
      const actor = meeting.participants.get(participantId);
      if (!meeting.projectShare || !mayControl(actor, meeting)) return;
      const row = await data.updateSharePresent(meetingCode, msg.index ?? msg.presentIndex);
      const presentIndex = Number((row && row.present_index) || msg.index || 0) || 0;
      meeting.projectShare = { ...meeting.projectShare, presentIndex };
      broadcast(meetingCode, { type: 'project-share-present', presentIndex, share: meeting.projectShare });
    });

    ctx.onWs('project-share-end', async ({ participantId, meeting, meetingCode }) => {
      const actor = meeting.participants.get(participantId);
      if (!mayControl(actor, meeting)) return;
      await data.endShare(meetingCode);
      meeting.projectShare = null;
      broadcast(meetingCode, { type: 'project-share-end' });
    });
  },
};
