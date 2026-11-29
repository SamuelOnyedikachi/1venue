// Meeting share of a project: open or close the in-meeting project pane.
import { onMessage } from '/js/room/registry.js';

onMessage('project-share', (R, m) => {
  R.projectShare = m.share || null;
  if (R.renderProjectShare) R.renderProjectShare();
});

onMessage('project-share-end', (R) => {
  R.projectShare = null;
  if (R.renderProjectShare) R.renderProjectShare();
});
