import { Injectable, inject } from '@angular/core';
import { Team } from '../models/team';
import { AuctionService } from './auction.service';
import { FirebaseService } from './firestore.service';
import { PlayerStoreService } from './player-store.service';

@Injectable({
  providedIn: 'root'
})
export class TeamService {

  firebase = inject(FirebaseService);

  auctionService = inject(AuctionService);

  private playerStore = inject(PlayerStoreService);

  private collection = 'teams';

  async getTeams(auctionId?: string): Promise<Team[]> {
  const activeAuctionId = auctionId || await this.auctionService.getActiveAuctionId();

  return activeAuctionId
    ? this.firebase.getAll<Team>(this.auctionCollection(activeAuctionId))
    : [];

  }


  async saveTeam(team: Team): Promise<boolean> {

    team.auctionId = team.auctionId || await this.auctionService.getActiveAuctionId();

    if (!team.auctionId) return false;

    const teams = await this.firebase.getAll<Team>(this.auctionCollection(team.auctionId));

    const exists = teams.some(

      x =>
        this.normaliseTeamName(x.teamName) ===
        this.normaliseTeamName(team.teamName)

    );

    if (exists) {

      return false;

    }

    if (!await this.canAddTeam()) return false;

    const teamNameKey = this.normaliseTeamName(team.teamName);
    return this.firebase.createIfNoMatchingField(
      this.auctionCollection(team.auctionId),
      `team_${encodeURIComponent(teamNameKey)}`,
      'teamNameKey',
      teamNameKey,
      { ...team, teamNameKey }
    );

  }

  async canAddTeam(): Promise<boolean> {
    const user = await this.auctionService.authService.waitForUser();
    if (this.auctionService.authService.isAdmin(user)) return true;

    const selectedAuction = await this.auctionService.get();
    const auction = selectedAuction?.activeAuctionId || selectedAuction?.id
      ? await this.auctionService.getAuctionById(selectedAuction.activeAuctionId || selectedAuction.id!)
      : selectedAuction;
    const teamLimit = Number(auction?.teamLimit ?? 8);
    return (await this.getTeams()).length < teamLimit;
  }

  // ===============================
  // Get Team By Id
  // ===============================

  async getTeamById(id: string): Promise<Team | undefined> {

    const teams = await this.getTeams();

    return teams.find(

      x => x.id === id

    );

  }

  async updateTeam(team: Team): Promise<boolean> {

    team.auctionId = team.auctionId || await this.auctionService.getActiveAuctionId();

    if (!team.auctionId) return false;

    const teams = await this.firebase.getAll<Team>(this.auctionCollection(team.auctionId));

    const duplicate = teams.find(

      x =>

        this.normaliseTeamName(x.teamName) ===

          this.normaliseTeamName(team.teamName)

        &&

        x.id !== team.id

    );

    if (duplicate) {

      return false;

    }

    await this.firebase.update(
  this.auctionCollection(team.auctionId),
  team.id!,
  team
);

    return true;

  }

  async deleteTeam(id: string) {

    const auctionId = await this.auctionService.getActiveAuctionId();
    if (!auctionId) return;

    const playerCollection = this.auctionService.auctionCollection(auctionId, 'players');
    const players = await this.auctionService.getPlayersForAuction(auctionId);
    const releasedPlayers = players
      .filter((player) => player.id && player.soldToTeamId === id)
      .map((player) => ({
        ...player,
        status: 'Available',
        soldToTeamId: '',
        soldPrice: 0
      }));

    try {
      await Promise.all(releasedPlayers.map((player) =>
        this.firebase.update(playerCollection, player.id!, player)
      ));
    } catch (error) {
      // Some player releases may have succeeded before another write failed.
      this.playerStore.invalidateAuction(auctionId);
      throw error;
    }

    const user = await this.auctionService.authService.waitForUser();
    if (user?.uid) {
      releasedPlayers.forEach((player) => this.playerStore.upsertPlayer(user.uid, auctionId, player));
    }

    await this.auctionService.deleteTeamBids(id);
    await this.firebase.delete(this.auctionCollection(auctionId), id);

  }

  async updateTeamPoints(

    teamId: string,

    bid: number

  ) {

    const team = await this.getTeamById(

      teamId

    );

    if (!team) {

      return;

    }

    team.remainingPoints -= bid;

    team.playersBought =
      (team.playersBought || 0) + 1;

    await this.updateTeam(team);

  }

  async reconcileTeams(pointsPerTeam: number, playersPerTeam: number): Promise<void> {
    const auctionId = await this.auctionService.getActiveAuctionId();
    if (!auctionId) return;
    await this.firebase.post(
      `/api/auctions/${encodeURIComponent(auctionId)}/teams/reconcile`,
      { pointsPerTeam, playersPerTeam }
    );
  }

  private normaliseTeamName(teamName: string): string {
    return String(teamName || '').trim().toLocaleLowerCase();
  }

  private auctionCollection(auctionId: string): string {
    return this.auctionService.auctionCollection(auctionId, this.collection);
  }

}
