import type { AdmissionMode } from '../../admissions/api';
import type { StopTimerSnapshot } from '../utils/activeBarathon.timer';

export type ActiveBarathonStop = {
  id: number;
  name: string;
  stop_type: 'bar' | 'food';
  latitude: number;
  longitude: number;
  stop_order: number;
  is_completed?: boolean;
};

export type ActiveBarathonParticipant = {
  id: number;
  role: string;
  user: {
    id: number;
    username: string;
    is_guest?: boolean;
  };
};

export type ActiveBarathonData = {
  can_end?: boolean;
  id: number;
  name: string;
  status: 'started';
  start_datetime: string;
  end_datetime: string | null;
  max_time_in_bar_minutes: number;
  travel_time_between_bars_minutes: number;
  created_by_user_id?: number;
  join_code?: string;
  invitation_mode?: AdmissionMode;
  participants?: ActiveBarathonParticipant[];
  stops: ActiveBarathonStop[];
  stop_timer?: StopTimerSnapshot | null;
};

export type TrackingPhase = 'en_route' | 'in_stop' | 'paused' | 'overtime' | 'finished';

export type LatLng = {
  latitude: number;
  longitude: number;
};
