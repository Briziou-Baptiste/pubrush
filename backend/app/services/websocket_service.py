from typing import Optional
from sqlalchemy import select

from app.models import Barathon, BarathonParticipant, User, utc_now
from app.websocket.registry import ws_manager

class WebSocketService:
    async def notify_barathon_started(
        self,
        barathon_id: int,
        participant_ids: list[int],
        started_by_user_id: int,
        started_at: str,
    ) -> None:
        event = {
            "type": "BARATHON_STARTED",
            "entity": "barathon",
            "barathon_id": barathon_id,
            "timestamp": started_at,
            "payload": {
                "status": "active",
                "started_by_user_id": started_by_user_id,
            },
        }

        ws_manager.enqueue_to_barathon(barathon_id, event)

        refresh_event = {
            "type": "BARATHON_LIST_REFRESH",
            "entity": "barathon",
            "barathon_id": barathon_id,
            "timestamp": started_at,
            "payload": {},
        }

        for user_id in participant_ids:
            ws_manager.enqueue_to_user(user_id, refresh_event)
            ws_manager.enqueue_to_user(user_id, event)
            
    async def notify_barathon_stopped(
        self,
        barathon_id: int,
        participant_ids: list[int],
        stopped_by_user_id: int,
        stopped_at: str,
    ) -> None:
        event = {
            "type": "BARATHON_STOPPED",
            "entity": "barathon",
            "barathon_id": barathon_id,
            "timestamp": stopped_at,
            "payload": {
                "status": "stopped",
                "stopped_by_user_id": stopped_by_user_id,
            },
        }

        # For detail screens connected to the barathon channel
        ws_manager.enqueue_to_barathon(barathon_id, event)

        refresh_event = {
            "type": "BARATHON_LIST_REFRESH",
            "entity": "barathon",
            "barathon_id": barathon_id,
            "timestamp": stopped_at,
            "payload": {},
        }

        for user_id in participant_ids:
            ws_manager.enqueue_to_user(user_id, refresh_event)
            ws_manager.enqueue_to_user(user_id, event)

    async def notify_barathon_next_step(
        self,
        barathon_id: int,
        participant_ids: list[int],
        completed_stop_id: int,
        next_stop_index: int,
        next_stop_id: Optional[int],
        advanced_by_user_id: int,
        timestamp: str,
    ) -> None:
        event = {
            "type": "BARATHON_NEXT_STEP",
            "entity": "barathon",
            "barathon_id": barathon_id,
            "timestamp": timestamp,
            "payload": {
                "completed_stop_id": completed_stop_id,
                "next_stop_index": next_stop_index,
                "next_stop_id": next_stop_id,
                "user_id": advanced_by_user_id,
            },
        }

        # Broadcast to the barathon room (/ws/barathons/{id})
        await ws_manager.broadcast_to_barathon(barathon_id, event)

    async def notify_barathon_stop_replaced(
        self,
        barathon_id: int,
        participant_ids: list[int],
        stop_id: int,
        old_name: str,
        new_name: str,
        reason: str,
        replaced_by_user_id: int,
        replaced_by_username: str,
        stops: list[dict],
        timestamp: str,
    ) -> None:
        event = {
            "type": "BARATHON_STOP_REPLACED",
            "entity": "barathon",
            "barathon_id": barathon_id,
            "timestamp": timestamp,
            "payload": {
                "stop_id": stop_id,
                "old_name": old_name,
                "new_name": new_name,
                "reason": reason,
                "user_id": replaced_by_user_id,
                "username": replaced_by_username,
                "stops": stops,
            },
        }
        await ws_manager.broadcast_to_barathon(barathon_id, event)

    async def notify_barathon_stop_added(
        self,
        barathon_id: int,
        participant_ids: list[int],
        added_stop: dict,
        position: str,
        added_by_user_id: int,
        added_by_username: str,
        stops: list[dict],
        timestamp: str,
    ) -> None:
        event = {
            "type": "BARATHON_STOP_ADDED",
            "entity": "barathon",
            "barathon_id": barathon_id,
            "timestamp": timestamp,
            "payload": {
                "added_stop": added_stop,
                "position": position,
                "user_id": added_by_user_id,
                "username": added_by_username,
                "stops": stops,
            },
        }
        await ws_manager.broadcast_to_barathon(barathon_id, event)

    async def notify_participant_joined(
        self,
        barathon_id: int,
        participant_ids: list[int],
        user_data: dict,
        participants_count: int,
        timestamp: str,
    ) -> None:
        event = {
            "type": "BARATHON_PARTICIPANT_JOINED",
            "entity": "barathon",
            "barathon_id": barathon_id,
            "timestamp": timestamp,
            "payload": {
                "user": user_data,
                "participants_count": participants_count,
            },
        }
        ws_manager.enqueue_to_barathon(barathon_id, event)
        refresh_event = {
            "type": "BARATHON_LIST_REFRESH",
            "entity": "barathon",
            "barathon_id": barathon_id,
            "timestamp": timestamp,
            "payload": {},
        }
        for user_id in participant_ids:
            ws_manager.enqueue_to_user(user_id, refresh_event)


    @staticmethod
    def notify_delegation_changed(barathon_id: int, user_id: int) -> None:
        ws_manager.enqueue_to_user(user_id, {"type": "BARATHON_ADMISSIONS_CHANGED", "barathon_id": barathon_id})

    @staticmethod
    async def notify_admissions_changed(db, barathon_id: int, changes: list) -> None:
        creator_id = db.scalar(select(Barathon.created_by_user_id).where(Barathon.id == barathon_id))
        managers = set(db.scalars(
            select(BarathonParticipant.user_id).join(User).where(
                BarathonParticipant.barathon_id == barathon_id,
                BarathonParticipant.role == "co_host", User.is_guest.is_(False),
            )
        ))
        if creator_id is not None:
            managers.add(creator_id)
        for user_id in managers:
            ws_manager.enqueue_to_user(user_id, {"type": "BARATHON_ADMISSIONS_CHANGED", "barathon_id": barathon_id})
        for request_id, requester_id, guest_name in changes:
            status_changed = {"type": "ADMISSION_STATUS_CHANGED", "request_id": request_id}
            if guest_name is None:
                if requester_id is not None:
                    ws_manager.enqueue_to_user(requester_id, status_changed)
            else:
                channel = f"admission:{request_id}"
                ws_manager.enqueue_to_user(channel, status_changed)
                ws_manager.close_user_channel(channel)

    async def notify_admission_request(self, db, request) -> None:
        await self.notify_admissions_changed(
            db, request.barathon_id, [(request.id, request.requester_id, request.guest_name)],
        )

    async def notify_admitted_member(self, db, member) -> None:
        user = db.get(User, member.user_id)
        ids = list(db.scalars(select(BarathonParticipant.user_id).where(
            BarathonParticipant.barathon_id == member.barathon_id,
        )))
        await self.notify_participant_joined(
            barathon_id=member.barathon_id, participant_ids=ids,
            user_data={"id": user.id, "username": user.username, "is_guest": user.is_guest},
            participants_count=len(ids), timestamp=utc_now().isoformat(),
        )


websocket_service = WebSocketService()

